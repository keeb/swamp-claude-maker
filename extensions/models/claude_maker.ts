import { z } from "npm:zod@4";

// Generates a swamp repo's CLAUDE.md from scratch, from live state, in the
// structure below:
//
//   <description>
//   ## Job loop
//   ## Workflows (compile targets)   — every workflow, then every behavior method
//   When the user asks for <workflow> — run it, then read what its steps wrote
//   ## Catalog contract (what swamp produces) — every data item + its query
//   ## Reference
//
// No prose beyond the fixed job loop: commands and pointers only. The whole
// file is overwritten on every run.
//
// Workflows, behavior definitions and type schemas have no method-context API,
// so they come from read-only `swamp … --json` calls in the repo. Data comes
// from `context.queryData`.

const SELF_TYPE = "@keeb/claude-maker";

/** The fixed `## Job loop` paragraph. */
export const JOB_LOOP =
  "Interpret intent → compile to swamp workflows or behavior methods → measure with `swamp data query`. Swamp is your runtime; it gives you perfect memory of everything that has ever run. It is also your agency. Anything you want to do, you do through swamp. Don't grep disk or read source to verify — query data.";

const GlobalArgsSchema = z.object({
  description: z.string().default("A collection of swamp workflows.")
    .describe("The opening line of the file: what this repo is"),
  exclude: z.array(z.string()).default(["command/shell"]).describe(
    "Behavior types left out (and their data)",
  ),
  collapseAt: z.number().int().min(2).default(6).describe(
    "A type with this many behaviors or more is addressed as `<name>`, with a list command",
  ),
  maxFields: z.number().int().min(1).default(12).describe(
    "Attribute names listed per catalog entry",
  ),
  swampBin: z.string().optional().describe(
    "swamp executable. Default: the running swamp binary, else `swamp` on PATH",
  ),
});

const GenerateArgsSchema = z.object({
  path: z.string().default("CLAUDE.md").describe(
    "File to write, relative to the repo root",
  ),
  dryRun: z.boolean().default(false).describe(
    "Build the file and store it as data without writing it",
  ),
});

const SummarySchema = z.object({
  generatedAt: z.string(),
  path: z.string(),
  dryRun: z.boolean(),
  changed: z.boolean(),
  workflows: z.number(),
  behaviors: z.number(),
  types: z.number(),
  dataSpecs: z.number(),
  skippedTypes: z.array(z.string()),
  bytes: z.number(),
});

// ---------------------------------------------------------------- inventory

/** The subset of JSON Schema read from workflow inputs and method arguments. */
export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  default?: unknown;
  description?: string;
  enum?: unknown[];
}

/** One workflow: name, description, inputs and the steps it runs. */
export interface WorkflowInfo {
  name: string;
  description: string;
  inputs?: JsonSchema;
  /** `<behavior> <method>` or `→ <workflow>`, in step order. */
  runs: string[];
}

/** One behavior type: its methods and its data output specs. */
export interface TypeInfo {
  type: string;
  methods: { name: string; description: string; arguments?: JsonSchema }[];
  specs: { specName: string; kind: string; description: string }[];
}

/** One stored data item (latest version), in short keys. */
export interface DataRow {
  /** behavior (definition) name */
  m: string;
  /** behavior type */
  t: string;
  /** spec name */
  s: string;
  /** data name */
  n: string;
  /** top-level attribute names */
  k?: string[];
  /** workflow whose run wrote the latest version */
  w?: string;
}

/** A report this repo has run, and what it ran on. */
export interface ReportInfo {
  name: string;
  description: string;
  /** `method`, `model` or `workflow` */
  scope: string;
  /** behaviors or workflows whose runs stored this report */
  owners: string[];
}

/** Everything the file is rendered from. */
export interface Inventory {
  self: string;
  workflows: WorkflowInfo[];
  /** behavior name → type */
  behaviors: Record<string, string>;
  types: Record<string, TypeInfo>;
  data: DataRow[];
  reports: ReportInfo[];
}

/** Rendering settings, mostly from the global arguments. */
export interface RenderOptions {
  description: string;
  exclude: string[];
  collapseAt: number;
  maxFields: number;
  /** Link SWAMP.md under Reference (it exists in the repo). */
  swampMd?: boolean;
}

// ---------------------------------------------------------------- rendering

/**
 * Split a description into its lead paragraph and the rest, keeping its
 * structure: each later paragraph or `- ` bullet becomes one detail. Wrapped
 * lines are joined. Nothing is cut.
 */
export function splitDescription(
  text: string | undefined,
): { lead: string; details: string[] } {
  const items: { text: string; bullet: boolean }[] = [];
  let current: { text: string; bullet: boolean } | null = null;
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) {
      current = null;
      continue;
    }
    const bullet = /^[-*]\s+/.exec(line);
    if (bullet) {
      current = { text: line.slice(bullet[0].length), bullet: true };
      items.push(current);
    } else if (current) {
      current.text += " " + line;
    } else {
      current = { text: line, bullet: false };
      items.push(current);
    }
  }
  const lead = items.length && !items[0].bullet ? items.shift()!.text : "";
  return { lead, details: items.map((i) => i.text) };
}

/** The whole description on one line. */
export function flatDescription(text: string | undefined): string {
  const { lead, details } = splitDescription(text);
  return [lead, ...details].filter((t) => t).join(" ");
}

function isType(schema: JsonSchema, t: string): boolean {
  return Array.isArray(schema.type)
    ? schema.type.includes(t)
    : schema.type === t;
}

function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]*$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** `--input` flags for an arguments/inputs schema; optional ones bracketed. */
export function inputFlags(schema: JsonSchema | undefined): string {
  const props = schema?.properties ?? {};
  const required = new Set(schema?.required ?? []);
  const flags: string[] = [];
  for (const [key, prop] of Object.entries(props)) {
    const isReq = required.has(key) && prop.default === undefined;
    let flag: string;
    if (isType(prop, "array") || isType(prop, "object")) {
      const shape = isType(prop, "array") ? "[…]" : "{…}";
      flag = `--input '${key}:json=${shape}'`;
    } else if (prop.default !== undefined && prop.default !== "") {
      flag = `--input ${shellQuote(`${key}=${String(prop.default)}`)}`;
    } else if (prop.enum?.length && prop.enum.length <= 6) {
      flag = `--input ${key}=<${prop.enum.join("|")}>`;
    } else {
      flag = `--input ${key}=<${key}>`;
    }
    flags.push(isReq ? flag : `[${flag}]`);
  }
  return flags.join(" ");
}

function cmd(...parts: string[]): string {
  return "`" + parts.filter((p) => p).join(" ") + "`";
}

function item(prefix: string, command: string, desc: string): string {
  return desc ? `${prefix} ${command} — ${desc}` : `${prefix} ${command}`;
}

/** A command line with its full description: lead inline, the rest nested. */
function described(command: string, description: string): string[] {
  const { lead, details } = splitDescription(description);
  return [item("-", command, lead), ...details.map((d) => `  - ${d}`)];
}

/** Shared prefix/suffix of data names, cut at a separator: `coverage-<…>`. */
export function namePattern(names: string[]): string {
  const uniq = [...new Set(names)];
  if (uniq.length === 1) return uniq[0];
  let pre = uniq[0];
  for (const n of uniq) {
    while (!n.startsWith(pre)) pre = pre.slice(0, -1);
  }
  // Cut back to a separator so a shared first letter isn't read as a prefix.
  pre = pre.replace(/[A-Za-z0-9]+$/, "");
  const rest = uniq.map((n) => n.slice(pre.length));
  let suf = rest[0];
  for (const n of rest) {
    while (!n.endsWith(suf)) suf = suf.slice(1);
  }
  suf = suf.replace(/^[A-Za-z0-9]+/, "");
  return `${pre}<…>${suf}`;
}

function celField(k: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)
    ? `attributes.${k}`
    : `attributes["${k}"]`;
}

interface DataGroup {
  /** behavior name, or type when the type is collapsed */
  owner: string;
  type: string;
  spec: string;
  byType: boolean;
  names: string[];
  fields: string[];
  description: string;
  /** workflows whose runs wrote these items */
  workflows: Set<string>;
}

function dataQuery(g: DataGroup): string {
  const owner = g.byType
    ? `modelType == "${g.owner}"`
    : `modelName == "${g.owner}"`;
  if (g.names.length === 1) {
    return `\`swamp data query '${owner} && name == "${
      g.names[0]
    }"' --select 'attributes'\``;
  }
  const picks = [
    ...(g.byType ? ['"behavior": modelName'] : []),
    '"name": name',
    ...g.fields.slice(0, 3).map((k) => `"${k}": ${celField(k)}`),
  ];
  return `\`swamp data query '${owner} && specName == "${g.spec}"' --select '{${
    picks.join(", ")
  }}'\``;
}

/** Render the whole CLAUDE.md. */
export function renderClaudeMd(inv: Inventory, opts: RenderOptions): string {
  const excluded = new Set([...opts.exclude, SELF_TYPE]);
  const out: string[] = [
    opts.description.trim(),
    "",
    "## Job loop",
    JOB_LOOP,
    "",
  ];

  // Behaviors grouped by type; big types are addressed as <name>.
  const byType = new Map<string, string[]>();
  for (const [name, type] of Object.entries(inv.behaviors)) {
    if (excluded.has(type) || !inv.types[type]) continue;
    byType.set(type, [...(byType.get(type) ?? []), name]);
  }
  const groups = [...byType.entries()]
    .map(([type, names]) => ({ type, names: names.sort() }))
    .sort((a, b) => a.names[0].localeCompare(b.names[0]));
  const collapsed = new Set(
    groups.filter((g) => g.names.length >= opts.collapseAt).map((g) => g.type),
  );

  // Data grouped by owner + spec.
  const dataMap = new Map<string, DataGroup>();
  for (const row of inv.data) {
    if (!row.s || excluded.has(row.t)) continue;
    const byTypeRow = collapsed.has(row.t);
    const owner = byTypeRow ? row.t : row.m;
    const key = `${owner}\u0000${row.s}`;
    let g = dataMap.get(key);
    if (!g) {
      const spec = inv.types[row.t]?.specs.find((s) => s.specName === row.s);
      g = {
        owner,
        type: row.t,
        spec: row.s,
        byType: byTypeRow,
        names: [],
        fields: [],
        description: flatDescription(spec?.description),
        workflows: new Set(),
      };
      dataMap.set(key, g);
    }
    g.names.push(row.n);
    if (row.w) g.workflows.add(row.w);
    for (const k of row.k ?? []) {
      if (!g.fields.includes(k)) g.fields.push(k);
    }
  }
  const data = [...dataMap.values()].sort((a, b) =>
    a.owner.localeCompare(b.owner) || a.spec.localeCompare(b.spec)
  );

  // ## Workflows (compile targets): workflows, then behavior methods.
  const workflows = [...inv.workflows].sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  out.push("## Workflows (compile targets)");
  for (const wf of workflows) {
    out.push(
      ...described(
        cmd("swamp workflow run", shellQuote(wf.name), inputFlags(wf.inputs)),
        wf.description,
      ),
    );
  }
  for (const { type, names } of groups) {
    let target: string;
    if (collapsed.has(type)) {
      out.push(item(
        "-",
        cmd(`swamp behavior list ${type} --json`),
        `the ${names.length} \`${type}\` behaviors.`,
      ));
      target = "<name>";
    } else {
      target = names.length === 1 ? names[0] : `<${names.join("|")}>`;
    }
    const methods = [...inv.types[type].methods].sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const m of methods) {
      out.push(
        ...described(
          cmd("swamp behavior run", target, m.name, inputFlags(m.arguments)),
          m.description,
        ),
      );
    }
  }
  // Reports run on behaviors.
  const workflowNames = new Set(workflows.map((w) => w.name));
  const reports = [...inv.reports].sort((a, b) => a.name.localeCompare(b.name));
  for (const r of reports) {
    const owners = r.owners.filter((o) =>
      !workflowNames.has(o) && !excluded.has(inv.behaviors[o])
    ).sort();
    if (!owners.length) continue;
    const target = owners.length === 1
      ? owners[0]
      : owners.length >= opts.collapseAt
      ? "<name>"
      : `<${owners.join("|")}>`;
    out.push(
      ...described(
        cmd("swamp report get", r.name, "--model", target, "--json"),
        r.description,
      ),
    );
  }
  out.push("");

  // When the user asks for <workflow>: run it, read what its steps wrote.
  for (const wf of workflows) {
    const owners: string[] = [];
    for (const run of wf.runs) {
      if (run.startsWith("→")) continue;
      const name = run.split(" ")[0];
      const type = inv.behaviors[name];
      const owner = collapsed.has(type) ? type : name;
      if (!owners.includes(owner)) owners.push(owner);
    }
    const reads = owners.flatMap((o) =>
      data.filter((g) => g.owner === o && g.workflows.has(wf.name))
    );
    const wfReports = reports.filter((r) => r.owners.includes(wf.name));
    if (!reads.length && !wfReports.length) continue;
    const short = wf.name.split("/").pop()!.replace(/[-_]+/g, " ");
    out.push(`When the user asks for ${short}`);
    out.push(item(
      "1.",
      cmd("swamp workflow run", shellQuote(wf.name), inputFlags(wf.inputs)),
      splitDescription(wf.description).lead,
    ));
    const steps = [
      ...wfReports.map((r) =>
        [
          cmd(
            "swamp report get",
            r.name,
            "--workflow",
            shellQuote(wf.name),
            "--json",
          ),
          flatDescription(r.description),
        ] as const
      ),
      ...reads.map((g) => [dataQuery(g), g.description] as const),
    ];
    steps.forEach(([c, d], i) => out.push(item(`${i + 2}.`, c, d)));
    out.push("");
  }

  // ## Catalog contract
  out.push("## Catalog contract (what swamp produces)");
  for (const g of data) {
    const shown = g.fields.slice(0, opts.maxFields);
    const more = g.fields.length - shown.length;
    const parts = [
      ...(g.description ? [g.description] : []),
      `${g.names.length} × \`${g.spec}\`, read with ${dataQuery(g)}.`,
      ...(shown.length
        ? [`Fields: ${shown.join(", ")}${more > 0 ? ` (+${more})` : ""}.`]
        : []),
    ];
    out.push(`- \`${g.owner}/${namePattern(g.names)}\` — ${parts.join(" ")}`);
  }
  out.push("");

  out.push("## Reference");
  if (opts.swampMd) out.push("- Swamp rules & skills: [SWAMP.md](./SWAMP.md).");
  out.push(
    "- Model params: `swamp behavior type describe <type> --json` — fetch, don't memorize.",
  );
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------- gathering

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

function resolveSwampBin(configured?: string): string {
  if (configured) return configured;
  try {
    const exec = Deno.execPath();
    if (/(^|[\\/])swamp(\.exe)?$/.test(exec)) return exec;
  } catch { /* fall through */ }
  return "swamp";
}

type SwampRunner = (args: string[]) => Promise<unknown>;

function swampRunner(
  bin: string,
  cwd: string,
  signal?: AbortSignal,
): SwampRunner {
  return async (args: string[]) => {
    // No method-context API lists workflows, definitions or type schemas, so
    // read-only `swamp … --json` calls fill the gap: fixed subcommands, names
    // passed as argv (no shell), documented in the README.
    // swamp-quality-ignore deno-command
    const out = await new Deno.Command(bin, {
      args: [...args, "--json"],
      cwd,
      stdout: "piped",
      stderr: "piped",
      env: { SWAMP_NO_INBOX_NOTICE: "1" },
      signal,
    }).output();
    const stdout = new TextDecoder().decode(out.stdout);
    if (!out.success) {
      const stderr = new TextDecoder().decode(out.stderr).trim();
      throw new Error(`swamp ${args.join(" ")} failed: ${stderr || stdout}`);
    }
    return JSON.parse(stdout);
  };
}

interface RawStep {
  type?: string;
  modelIdOrName?: string;
  modelType?: string;
  modelName?: string;
  methodName?: string;
  workflowIdOrName?: string;
}

interface RawWorkflow {
  name: string;
  description?: string;
  inputs?: JsonSchema;
  jobs?: { steps?: { task?: RawStep }[] }[];
}

interface RawType {
  type?: { normalized?: string; raw?: string } | string;
  methods?: { name: string; description?: string; arguments?: JsonSchema }[];
  dataOutputSpecs?: { specName: string; kind?: string; description?: string }[];
}

type QueryData = (predicate: string, select?: string) => Promise<unknown[]>;

interface Logger {
  info: (msg: string, props?: Record<string, unknown>) => void;
  warning: (msg: string, props?: Record<string, unknown>) => void;
}

/**
 * Collect workflows, behaviors, type schemas and data from a repo.
 * `swamp` runs read-only CLI calls; `queryData` is the method context's.
 */
export async function gather(
  swamp: SwampRunner,
  queryData: QueryData,
  self: string,
  exclude: string[],
  logger?: Logger,
): Promise<{ inventory: Inventory; skippedTypes: string[] }> {
  // Behavior definitions
  const list = await swamp(["behavior", "list"]) as {
    results?: { name: string; type: string }[];
  };
  const behaviors: Record<string, string> = {};
  for (const b of list.results ?? []) behaviors[b.name] = b.type;

  // Workflows, and the behaviors their steps run
  const search = await swamp(["workflow", "search"]) as {
    results?: { name: string }[];
  };
  const raws = await mapLimit(
    (search.results ?? []).map((w) => w.name),
    6,
    (name) => swamp(["workflow", "get", name]) as Promise<RawWorkflow>,
  );
  const workflows: WorkflowInfo[] = raws.map((wf) => {
    const runs: string[] = [];
    for (const job of wf.jobs ?? []) {
      for (const step of job.steps ?? []) {
        const t = step.task ?? {};
        if (t.type === "workflow" && t.workflowIdOrName) {
          runs.push(`→ ${t.workflowIdOrName}`);
          continue;
        }
        const name = t.modelName ?? t.modelIdOrName;
        if (!name) continue;
        if (t.modelType && !behaviors[name]) behaviors[name] = t.modelType;
        if (exclude.includes(behaviors[name] ?? t.modelType ?? "")) continue;
        runs.push(t.methodName ? `${name} ${t.methodName}` : name);
      }
    }
    return {
      name: wf.name,
      description: wf.description ?? "",
      inputs: wf.inputs,
      runs,
    };
  });

  // Data inventory: names, then top-level attribute names (a select whose
  // path is absent on a record nulls that row, so they're asked separately).
  const base = await queryData(
    'specName != ""',
    '{"m": modelName, "t": modelType, "s": specName, "n": name}',
  ) as (DataRow | null)[];
  const fields = new Map<string, string[]>();
  const writers = new Map<string, string>();
  try {
    const withWorkflow = await queryData(
      'specName != ""',
      '{"m": modelName, "s": specName, "n": name, "w": workflowName}',
    ) as (DataRow | null)[];
    for (const r of withWorkflow) {
      if (r?.w) writers.set(`${r.m}\u0000${r.s}\u0000${r.n}`, r.w);
    }
  } catch (err) {
    logger?.warning("Workflow provenance unavailable: {error}", {
      error: (err as Error).message,
    });
  }
  try {
    const withKeys = await queryData(
      'specName != ""',
      '{"m": modelName, "s": specName, "n": name, "k": attributes.map(k, k)}',
    ) as (DataRow | null)[];
    for (const r of withKeys) {
      if (r?.k) fields.set(`${r.m}\u0000${r.s}\u0000${r.n}`, r.k);
    }
  } catch (err) {
    logger?.warning("Attribute names unavailable: {error}", {
      error: (err as Error).message,
    });
  }
  const data = base.filter((r): r is DataRow => !!r).map((r) => ({
    ...r,
    k: fields.get(`${r.m}\u0000${r.s}\u0000${r.n}`),
    w: writers.get(`${r.m}\u0000${r.s}\u0000${r.n}`),
  }));

  // Type schemas for every behavior type and every type that owns data
  const typeNames = [
    ...new Set([...Object.values(behaviors), ...data.map((r) => r.t)]),
  ].filter((t) => t && t !== SELF_TYPE && !exclude.includes(t)).sort();
  const types: Record<string, TypeInfo> = {};
  const skippedTypes: string[] = [];
  await mapLimit(typeNames, 6, async (type) => {
    try {
      const raw = await swamp([
        "behavior",
        "type",
        "describe",
        type,
      ]) as RawType;
      types[type] = {
        type,
        methods: (raw.methods ?? []).map((m) => ({
          name: m.name,
          description: m.description ?? "",
          arguments: m.arguments,
        })),
        specs: (raw.dataOutputSpecs ?? []).map((s) => ({
          specName: s.specName,
          kind: s.kind ?? "resource",
          description: s.description ?? "",
        })),
      };
    } catch (err) {
      skippedTypes.push(type);
      logger?.warning("Skipping type {type}: {error}", {
        type,
        error: (err as Error).message.split("\n")[0],
      });
    }
  });

  // Reports: what is installed, and where this repo has stored their output
  // (`report-<name without @, / as ->` under the behavior or workflow).
  const reports: ReportInfo[] = [];
  try {
    const list = await swamp(["report", "list"]) as {
      results?: { name: string; description?: string; scope?: string }[];
    };
    const outputs = await queryData(
      'name.startsWith("report-")',
      '{"m": modelName, "n": name}',
    ) as ({ m?: string; n?: string } | null)[];
    for (const r of list.results ?? []) {
      if (r.name.startsWith("@swamp/")) continue;
      const stored = "report-" + r.name.replace(/^@/, "").replaceAll("/", "-");
      const owners = [
        ...new Set(
          outputs.filter((o) => o?.m && o.n === stored).map((o) => o!.m!),
        ),
      ];
      if (!owners.length) continue;
      reports.push({
        name: r.name,
        description: r.description ?? "",
        scope: r.scope ?? "",
        owners,
      });
    }
  } catch (err) {
    logger?.warning("Reports unavailable: {error}", {
      error: (err as Error).message.split("\n")[0],
    });
  }

  return {
    inventory: { self, workflows, behaviors, types, data, reports },
    skippedTypes: skippedTypes.sort(),
  };
}

// ---------------------------------------------------------------- behavior

/** The `@keeb/claude-maker` behavior: one method, `generate`. */
export const model = {
  type: "@keeb/claude-maker",
  version: "2026.12.06.2",
  globalArguments: GlobalArgsSchema,
  resources: {
    summary: {
      description:
        "One generate run: target path, whether the file changed, and counts of workflows, behaviors, types and data specs indexed.",
      schema: SummarySchema,
      lifetime: "infinite",
      garbageCollection: 20,
    },
  },
  files: {
    claudeMd: {
      description: "The generated CLAUDE.md (markdown).",
      contentType: "text/markdown",
      lifetime: "infinite",
      garbageCollection: 20,
    },
  },
  methods: {
    generate: {
      description:
        "Write this repo's CLAUDE.md from scratch from live swamp state: workflows, behavior methods, recipes that read each workflow's data, and the data catalog.",
      arguments: GenerateArgsSchema,
      execute: async (
        args: z.infer<typeof GenerateArgsSchema>,
        context: {
          repoDir: string;
          signal?: AbortSignal;
          globalArgs: z.infer<typeof GlobalArgsSchema>;
          definition: { name: string };
          logger: Logger;
          queryData: QueryData;
          writeResource: (
            spec: string,
            name: string,
            data: Record<string, unknown>,
          ) => Promise<{ name: string }>;
          createFileWriter: (
            spec: string,
            name: string,
          ) => { writeText: (text: string) => Promise<{ name: string }> };
        },
      ) => {
        const g = context.globalArgs;
        context.logger.info("Indexing {repo}", { repo: context.repoDir });
        const swamp = swampRunner(
          resolveSwampBin(g.swampBin),
          context.repoDir,
          context.signal,
        );
        const { inventory, skippedTypes } = await gather(
          swamp,
          context.queryData,
          context.definition.name,
          g.exclude,
          context.logger,
        );
        const path = args.path.startsWith("/")
          ? args.path
          : `${context.repoDir}/${args.path}`;
        let existing: string | null = null;
        try {
          existing = await Deno.readTextFile(path);
        } catch (err) {
          if (!(err instanceof Deno.errors.NotFound)) throw err;
        }
        let swampMd = false;
        try {
          swampMd = (await Deno.stat(`${context.repoDir}/SWAMP.md`)).isFile;
        } catch { /* no SWAMP.md */ }
        const next = renderClaudeMd(inventory, {
          description: g.description,
          exclude: g.exclude,
          collapseAt: g.collapseAt,
          maxFields: g.maxFields,
          swampMd,
        });
        const changed = next !== existing;
        if (changed && !args.dryRun) {
          // Write beside the target and rename, so an interrupted run never
          // leaves a truncated CLAUDE.md.
          const tmp = `${path}.claude-maker.tmp`;
          await Deno.writeTextFile(tmp, next);
          await Deno.rename(tmp, path);
        }
        context.logger.info(
          "{verb} {path}: {workflows} workflows, {behaviors} behaviors, {types} types",
          {
            verb: args.dryRun
              ? "Built (dry run)"
              : changed
              ? "Wrote"
              : "Unchanged",
            path,
            workflows: inventory.workflows.length,
            behaviors: Object.keys(inventory.behaviors).length,
            types: Object.keys(inventory.types).length,
          },
        );

        const fileHandle = await context.createFileWriter(
          "claudeMd",
          "claude-md",
        )
          .writeText(next);
        const summary = await context.writeResource("summary", "summary", {
          generatedAt: new Date().toISOString(),
          path,
          dryRun: args.dryRun,
          changed,
          workflows: inventory.workflows.length,
          behaviors: Object.keys(inventory.behaviors).length,
          types: Object.keys(inventory.types).length,
          dataSpecs: new Set(
            inventory.data.filter((r) => r.s).map((r) => `${r.m}/${r.s}`),
          ).size,
          skippedTypes,
          bytes: new TextEncoder().encode(next).length,
        });
        return { dataHandles: [summary, fileHandle] };
      },
    },
  },
};
