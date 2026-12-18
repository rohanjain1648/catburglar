import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { Room } from "./inspector.ts";

export interface Config {
  repo: string;
  home: string;
  runs: string;
  base: string;
  rooms: Room[];
  limits: {
    windowsPerFile: number;
    locksPerNight: number;
    locksmithMinutes: number;
    gateMinutes: number;
    patrolMinutes: number;
  };
  merge: "hold" | "auto";
  sonar?: { host: string; project: string; organization?: string; token?: string };
  tirion: { command: string; args: string[]; env: Record<string, string> };
  model?: string;
  webhook?: string;
}

type Raw = Record<string, unknown>;
const defaults = { windowsPerFile: 25, locksPerNight: 40, locksmithMinutes: 12, gateMinutes: 20, patrolMinutes: 10 };

function object(value: unknown, field: string): Raw {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  return value as Raw;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function readConfig(repo: string): Raw {
  const path = join(repo, "catburglar.config.json");
  if (!existsSync(path)) return {};
  try {
    return object(JSON.parse(readFileSync(path, "utf8")), "config");
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Invalid catburglar.config.json: ${error.message}`);
    }
    throw error;
  }
}

function readRooms(raw: Raw): Room[] {
  const rooms = raw.rooms ?? [];
  if (!Array.isArray(rooms)) throw new Error("rooms must be an array");
  return rooms.map((value, index) => {
    const field = `rooms[${index}]`;
    const room = object(value, field);
    const test = object(room.test, `${field}.test`);
    if (!Array.isArray(room.src) || !room.src.every((item) => typeof item === "string")) {
      throw new Error(`${field}.src must be a string array`);
    }
    if (!Array.isArray(test.args) || !test.args.every((item) => typeof item === "string")) {
      throw new Error(`${field}.test.args must be a string array`);
    }
    if (typeof room.timeoutMs !== "number" || room.timeoutMs <= 0) {
      throw new Error(`${field}.timeoutMs must be positive`);
    }
    return {
      id: requiredString(room.id, `${field}.id`),
      dir: requiredString(room.dir, `${field}.dir`),
      src: room.src,
      tests: requiredString(room.tests, `${field}.tests`),
      test: { command: requiredString(test.command, `${field}.test.command`), args: test.args },
      timeoutMs: room.timeoutMs,
    };
  });
}

function readLimits(raw: Raw): Config["limits"] {
  const limits = { ...defaults, ...object(raw.limits ?? {}, "limits") };
  for (const [key, value] of Object.entries(limits)) {
    if (typeof value !== "number" || value <= 0) throw new Error(`limits.${key} must be positive`);
  }
  return limits as Config["limits"];
}

function readTirion(raw: Raw, env: Record<string, string | undefined>): Config["tirion"] {
  const settings = object(raw.tirion ?? {}, "tirion");
  const fileEnv = object(settings.env ?? {}, "tirion.env");
  const tirionEnv: Record<string, string> = {};
  for (const [name, value] of Object.entries(fileEnv)) {
    if (typeof value !== "string") throw new Error(`tirion.env.${name} must be a string`);
    tirionEnv[name] = value;
  }
  if (Array.isArray(raw.tirionEnv)) {
    for (const name of raw.tirionEnv) requiredString(name, "tirionEnv[]");
  } else if (raw.tirionEnv !== undefined) {
    throw new Error("tirionEnv must be a string array");
  }
  const names = new Set(["TIRION_HOME", "LOCALAPPDATA", "APPDATA"]);
  for (const name of Object.keys(env)) {
    if (name.startsWith("XDG_") || name.startsWith("TIRION_VORTEX_")) names.add(name);
  }
  for (const name of (raw.tirionEnv as string[] | undefined) ?? []) names.add(name);
  for (const name of names) {
    const value = env[name];
    if (value !== undefined) tirionEnv[name] = value;
  }
  const args = settings.args ?? [];
  if (!Array.isArray(args) || !args.every((value) => typeof value === "string")) {
    throw new Error("tirion.args must be a string array");
  }
  return {
    command: env.TIRION_BIN ?? (typeof settings.command === "string" ? settings.command : "tirion"),
    args,
    env: tirionEnv,
  };
}

function readSonar(raw: Raw, env: Record<string, string | undefined>): Config["sonar"] {
  const settings = object(raw.sonar ?? {}, "sonar");
  const host = env.SONAR_HOST_URL ?? settings.host ?? "https://sonarcloud.io";
  const project = env.SONAR_PROJECT_KEY ?? settings.project;
  const organization = env.SONAR_ORGANIZATION ?? settings.organization;
  if (typeof host !== "string") throw new Error("sonar.host must be a string");
  if (project === undefined) return undefined;
  const validProject = requiredString(project, "sonar.project");
  const sonar: NonNullable<Config["sonar"]> = { host, project: validProject };
  if (organization !== undefined) {
    sonar.organization = requiredString(organization, "sonar.organization");
  }
  if (env.SONAR_TOKEN !== undefined) sonar.token = env.SONAR_TOKEN;
  return sonar;
}

export function loadConfig(repo: string, env: Record<string, string | undefined>): Config {
  const raw = readConfig(repo);
  const merge = raw.merge ?? "hold";
  if (merge !== "hold" && merge !== "auto") throw new Error("merge must be hold or auto");
  const config: Config = {
    repo,
    home: join(repo, ".catburglar"),
    runs: join(repo, "runs"),
    base: typeof raw.base === "string" ? raw.base : "main",
    rooms: readRooms(raw),
    limits: readLimits(raw),
    merge,
    tirion: readTirion(raw, env),
  };
  const sonar = readSonar(raw, env);
  if (sonar) config.sonar = sonar;
  if (env.OMEGA_MODEL ?? raw.model) config.model = env.OMEGA_MODEL ?? String(raw.model);
  if (env.MORNING_WEBHOOK_URL ?? raw.webhook) config.webhook = env.MORNING_WEBHOOK_URL ?? String(raw.webhook);
  return config;
}

// A blank value means "not set", so a copied .env.example changes nothing, and the shell always wins.
export function loadEnvFile(path: string, env: Record<string, string | undefined> = process.env): void {
  if (!existsSync(path)) return;
  for (const [name, value] of Object.entries(parseEnv(readFileSync(path, "utf8")))) {
    if (value && env[name] === undefined) env[name] = value;
  }
}
