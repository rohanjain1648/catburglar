export interface FileIntel {
  coverage?: number;
  complexity?: number;
  lines?: number;
  openIssues: number;
}
export type Gate =
  | { status: "passed" | "failed"; conditions: string[]; url: string }
  | { status: "none"; reason: string; url: string };
type SonarOptions = {
  host: string;
  project: string;
  token?: string;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
};
type ComponentTree = {
  paging?: { total?: number };
  components?: Array<{ path?: string; measures?: Array<{ metric: string; value: string }> }>;
};
type IssueFacets = { facets?: Array<{ property: string; values: Array<{ val: string; count: number }> }> };
type GateCondition = {
  status?: string;
  metricKey?: string;
  actualValue?: string;
  errorThreshold?: string;
  comparator?: string;
};
type GateStatus = {
  projectStatus?: {
    status?: string;
    conditions?: GateCondition[];
  };
};

export class Sonar {
  private readonly host: string;
  private readonly project: string;
  private readonly token?: string;
  private readonly request: typeof fetch;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(options: SonarOptions) {
    this.host = options.host.replace(/\/$/, "");
    this.project = options.project;
    this.token = options.token;
    this.request = options.fetch ?? fetch;
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private async get(path: string, params: Record<string, string>, attempt = 0): Promise<Response> {
    const url = new URL(`${this.host}/api/${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    let response: Response;
    try {
      response = await this.request(url, { headers });
    } catch {
      if (attempt < 3) {
        await this.wait(500 * (attempt + 1));
        return this.get(path, params, attempt + 1);
      }
      throw new Error("SonarQube request failed");
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      await this.wait(500 * (attempt + 1));
      return this.get(path, params, attempt + 1);
    }
    if (!response.ok) {
      throw Object.assign(new Error(`SonarQube returned HTTP ${response.status}`), { status: response.status });
    }
    return response;
  }

  async intel(): Promise<Map<string, FileIntel>> {
    const results = new Map<string, FileIntel>();
    let page = 1;
    let total = Number.POSITIVE_INFINITY;
    while ((page - 1) * 500 < total) {
      const params = {
        component: this.project,
        metricKeys: "coverage,complexity,ncloc",
        qualifiers: "FIL",
        ps: "500",
        p: String(page),
      };
      const response = await this.get("measures/component_tree", params);
      const data = await response.json() as ComponentTree;
      total = data.paging?.total ?? 0;
      this.addMeasures(results, data.components ?? []);
      page++;
    }
    const response = await this.get("issues/search", {
      componentKeys: this.project,
      resolved: "false",
      facets: "files",
      ps: "1",
    });
    const data = await response.json() as IssueFacets;
    this.addIssueFacets(results, data.facets ?? []);
    return results;
  }

  private addMeasures(
    results: Map<string, FileIntel>,
    components: NonNullable<ComponentTree["components"]>,
  ): void {
    for (const component of components) {
      if (!component.path) continue;
      const item = results.get(component.path) ?? { openIssues: 0 };
      for (const measure of component.measures ?? []) {
        const value = Number(measure.value);
        if (measure.metric === "coverage") item.coverage = value;
        if (measure.metric === "complexity") item.complexity = value;
        if (measure.metric === "ncloc") item.lines = value;
      }
      results.set(component.path, item);
    }
  }

  private addIssueFacets(results: Map<string, FileIntel>, facets: NonNullable<IssueFacets["facets"]>): void {
    for (const facet of facets) {
      if (facet.property !== "files") continue;
      for (const value of facet.values) {
        const item = results.get(value.val) ?? { openIssues: 0 };
        item.openIssues = value.count;
        results.set(value.val, item);
      }
    }
  }

  async waitForGate(target: { pullRequest: string; commit: string }, timeoutMs: number): Promise<Gate> {
    const deadline = Date.now() + timeoutMs;
    const query = `id=${encodeURIComponent(this.project)}&pullRequest=${encodeURIComponent(target.pullRequest)}`;
    const url = `${this.host}/dashboard?${query}`;
    while (Date.now() < deadline) {
      try {
        const response = await this.get("project_pull_requests/list", { project: this.project });
        const data = await response.json() as { pullRequests?: Array<{ key: string; commit?: { sha?: string } }> };
        const pullRequest = data.pullRequests?.find((item) => item.key === target.pullRequest);
        if (pullRequest?.commit?.sha === target.commit) return await this.readGate(target.pullRequest, url);
      } catch (error) {
        const result = this.unavailable(error, url);
        if (result) return result;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await this.wait(Math.min(15_000, remaining));
    }
    return { status: "none", reason: "Timed out waiting for matching analysis", url };
  }

  async mainGate(): Promise<Gate> {
    const url = `${this.host}/dashboard?id=${encodeURIComponent(this.project)}`;
    try {
      return await this.readGate(undefined, url);
    } catch (error) {
      return this.unavailable(error, url) ?? { status: "none", reason: "SonarQube unavailable", url };
    }
  }

  private async readGate(pullRequest: string | undefined, url: string): Promise<Gate> {
    const params: Record<string, string> = { projectKey: this.project };
    if (pullRequest) params.pullRequest = pullRequest;
    const response = await this.get("qualitygates/project_status", params);
    const data = await response.json() as GateStatus;
    const status = data.projectStatus?.status;
    if (status === "NONE") return { status: "none", reason: "No quality gate", url };
    if (status === "OK") return { status: "passed", conditions: [], url };
    const conditions = (data.projectStatus?.conditions ?? [])
      .filter((condition) => condition.status === "ERROR")
      .map((condition) => this.conditionText(condition));
    return { status: "failed", conditions, url };
  }

  private conditionText(condition: GateCondition): string {
    const name = condition.metricKey ?? "condition";
    const actual = condition.actualValue ?? "unknown";
    const threshold = condition.errorThreshold ?? "unknown";
    if (condition.comparator === "GT") return `${name} ${actual}, must be at most ${threshold}`;
    return `${name} ${actual}, needs at least ${threshold}`;
  }

  private unavailable(error: unknown, url: string): Gate | undefined {
    const status = typeof error === "object" && error !== null && "status" in error
      ? Number((error as { status: number }).status)
      : 0;
    if ([401, 403, 404].includes(status)) {
      return { status: "none", reason: `SonarQube returned HTTP ${status}`, url };
    }
    if (error instanceof Error && error.message === "SonarQube request failed") {
      return { status: "none", reason: error.message, url };
    }
    return undefined;
  }
}
