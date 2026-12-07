import { assertEquals } from "jsr:@std/assert@1.0.19";
import {
  flatDescription,
  gather,
  inputFlags,
  type Inventory,
  JOB_LOOP,
  namePattern,
  renderClaudeMd,
  splitDescription,
} from "./claude_maker.ts";

const opts = {
  description: "Test repo.",
  exclude: ["command/shell"],
  collapseAt: 3,
  maxFields: 4,
  swampMd: true,
};

Deno.test("splitDescription keeps everything: lead, then paragraphs and bullets", () => {
  assertEquals(
    splitDescription(
      "Scrape the list, enrich each show,\nand evaluate two ways:\n" +
        "- deterministic: score\n  → `recommendations`.\n- TypeSafe: Jev answers.\n\n" +
        "Held jobs stay in staging (e.g. under 0.83).\n",
    ),
    {
      lead: "Scrape the list, enrich each show, and evaluate two ways:",
      details: [
        "deterministic: score → `recommendations`.",
        "TypeSafe: Jev answers.",
        "Held jobs stay in staging (e.g. under 0.83).",
      ],
    },
  );
  assertEquals(splitDescription("- only a bullet"), {
    lead: "",
    details: ["only a bullet"],
  });
  assertEquals(splitDescription(undefined), { lead: "", details: [] });
  assertEquals(flatDescription("A.\n- b\n- c"), "A. b c");
});

Deno.test("inputFlags: required bare, optional bracketed with defaults, json for arrays", () => {
  assertEquals(
    inputFlags({
      properties: {
        show: { type: "string" },
        sinceHours: { type: "integer", default: 336 },
        scene: { type: "string", default: "" },
        lane: { type: "string", enum: ["a", "b"] },
        ids: { type: "array" },
        q: { type: "string", default: "two words" },
      },
      required: ["show", "ids"],
    }),
    "--input show=<show> [--input sinceHours=336] [--input scene=<scene>] " +
      "[--input lane=<a|b>] --input 'ids:json=[…]' [--input 'q=two words']",
  );
  assertEquals(inputFlags(undefined), "");
});

Deno.test("namePattern keeps whole-word prefixes and suffixes", () => {
  assertEquals(namePattern(["current"]), "current");
  assertEquals(
    namePattern(["coverage-9-1-1-s09", "coverage-a-killer-s01"]),
    "coverage-<…>",
  );
  assertEquals(namePattern(["bridge-abc", "bridge-abd"]), "bridge-<…>");
  assertEquals(namePattern(["eval-a-json", "eval-b-json"]), "eval-<…>-json");
  assertEquals(namePattern(["alpha", "beta"]), "<…>");
});

const inv: Inventory = {
  self: "claude-md",
  workflows: [{
    name: "new-episodes",
    description: "Is a new show out? Long tail.\n- uses predb\n- then dedup",
    inputs: { properties: { show: { type: "string" } }, required: ["show"] },
    runs: ["predb aired", "predb aired", "→ child"],
  }],
  behaviors: {
    predb: "@keeb/predb",
    "mount-check": "command/shell",
    "e1": "@keeb/resend/email",
    "e2": "@keeb/resend/email",
    "e3": "@keeb/resend/email",
    "claude-md": "@keeb/claude-maker",
  },
  types: {
    "@keeb/predb": {
      type: "@keeb/predb",
      methods: [{
        name: "aired",
        description: "Every episode pre'd in the window. More.",
        arguments: {
          properties: { show: { type: "string" } },
          required: ["show"],
        },
      }],
      specs: [{
        specName: "coverage",
        kind: "resource",
        description: "Season coverage per group. More.",
      }],
    },
    "@keeb/resend/email": {
      type: "@keeb/resend/email",
      methods: [{ name: "send", description: "Send it." }],
      specs: [],
    },
  },
  data: [
    {
      m: "predb",
      t: "@keeb/predb",
      s: "coverage",
      n: "coverage-a-s01",
      k: ["show", "season", "my-field", "x", "y"],
      w: "new-episodes",
    },
    {
      m: "predb",
      t: "@keeb/predb",
      s: "coverage",
      n: "coverage-b-s02",
      k: ["show", "z"],
    },
    {
      m: "predb",
      t: "@keeb/predb",
      s: "stats",
      n: "current",
      w: "new-episodes",
    },
    // written by another workflow: in the catalog, not in this recipe
    { m: "predb", t: "@keeb/predb", s: "releases", n: "search-x", w: "other" },
    { m: "e1", t: "@keeb/resend/email", s: "email", n: "email" },
    { m: "e2", t: "@keeb/resend/email", s: "email", n: "email" },
    { m: "mount-check", t: "command/shell", s: "log", n: "log" },
    { m: "predb", t: "@keeb/predb", s: "", n: "report-swamp-method-summary" },
  ],
  reports: [
    {
      name: "@keeb/radar-summary",
      description: "Aired, not on disk.",
      scope: "workflow",
      owners: ["new-episodes"],
    },
    {
      name: "@keeb/dedup-summary",
      description: "What is new.",
      scope: "method",
      owners: ["predb", "mount-check"],
    },
  ],
};

Deno.test("renderClaudeMd: whole file in the house structure", () => {
  const coverageQuery =
    `\`swamp data query 'modelName == "predb" && specName == "coverage"' --select '{"name": name, "show": attributes.show, "season": attributes.season, "my-field": attributes["my-field"]}'\``;
  const statsQuery =
    `\`swamp data query 'modelName == "predb" && name == "current"' --select 'attributes'\``;
  const emailQuery =
    `\`swamp data query 'modelType == "@keeb/resend/email" && specName == "email"' --select '{"behavior": modelName, "name": name}'\``;
  assertEquals(
    renderClaudeMd(inv, opts),
    [
      "Test repo.",
      "",
      "## Job loop",
      JOB_LOOP,
      "",
      "## Workflows (compile targets)",
      "- `swamp workflow run new-episodes --input show=<show>` — Is a new show out? Long tail.",
      "  - uses predb",
      "  - then dedup",
      "- `swamp behavior list @keeb/resend/email --json` — the 3 `@keeb/resend/email` behaviors.",
      "- `swamp behavior run <name> send` — Send it.",
      "- `swamp behavior run predb aired --input show=<show>` — Every episode pre'd in the window. More.",
      "- `swamp report get @keeb/dedup-summary --model predb --json` — What is new.",
      "",
      "When the user asks for new episodes",
      "1. `swamp workflow run new-episodes --input show=<show>` — Is a new show out? Long tail.",
      "2. `swamp report get @keeb/radar-summary --workflow new-episodes --json` — Aired, not on disk.",
      `3. ${coverageQuery} — Season coverage per group. More.`,
      `4. ${statsQuery}`,
      "",
      "## Catalog contract (what swamp produces)",
      `- \`@keeb/resend/email/email\` — 2 × \`email\`, read with ${emailQuery}.`,
      `- \`predb/coverage-<…>\` — Season coverage per group. More. 2 × \`coverage\`, read with ${coverageQuery}. Fields: show, season, my-field, x (+2).`,
      `- \`predb/search-x\` — 1 × \`releases\`, read with \`swamp data query 'modelName == "predb" && name == "search-x"' --select 'attributes'\`.`,
      `- \`predb/current\` — 1 × \`stats\`, read with ${statsQuery}.`,
      "",
      "## Reference",
      "- Swamp rules & skills: [SWAMP.md](./SWAMP.md).",
      "- Model params: `swamp behavior type describe <type> --json` — fetch, don't memorize.",
      "",
    ].join("\n"),
  );
});

Deno.test("renderClaudeMd: no SWAMP.md link, no recipe for a workflow with no data or reports", () => {
  const out = renderClaudeMd(
    { ...inv, data: [], reports: [] },
    { ...opts, swampMd: false },
  );
  assertEquals(out.includes("When the user asks"), false);
  assertEquals(out.includes("SWAMP.md"), false);
  assertEquals(out.includes("mount-check"), false);
  assertEquals(out.includes("claude-md"), false);
});

Deno.test("gather: definitions + workflow step targets, data with fields", async () => {
  const calls: string[] = [];
  const swamp = (args: string[]): Promise<unknown> => {
    calls.push(args.join(" "));
    const key = args.join(" ");
    if (key === "behavior list") {
      return Promise.resolve({
        results: [{ name: "user", type: "@keeb/user" }],
      });
    }
    if (key === "workflow search") {
      return Promise.resolve({ results: [{ name: "wf" }] });
    }
    if (key === "workflow get wf") {
      return Promise.resolve({
        name: "wf",
        description: "Does it.",
        jobs: [{
          steps: [
            {
              task: {
                type: "model_method",
                modelIdOrName: "user",
                methodName: "fetch",
              },
            },
            {
              task: {
                type: "model_method",
                modelType: "@keeb/predb",
                modelName: "predb",
                methodName: "aired",
              },
            },
            {
              task: {
                type: "model_method",
                modelType: "command/shell",
                modelName: "sh",
                methodName: "execute",
              },
            },
            { task: { type: "workflow", workflowIdOrName: "child" } },
          ],
        }],
      });
    }
    if (key === "report list") {
      return Promise.resolve({
        results: [
          { name: "@swamp/method-summary", scope: "method" },
          { name: "@keeb/wf-sum", description: "Sum.", scope: "workflow" },
          { name: "@keeb/never-ran", scope: "method" },
        ],
      });
    }
    if (key === "behavior type describe @keeb/gone") {
      return Promise.reject(new Error("unknown type"));
    }
    if (args[0] === "behavior" && args[1] === "type") {
      return Promise.resolve({
        methods: [{ name: "m" }],
        dataOutputSpecs: [{
          specName: "s",
          kind: "resource",
          description: "d",
        }],
      });
    }
    return Promise.reject(new Error(`unexpected ${key}`));
  };
  const queryData = (p: string, select?: string): Promise<unknown[]> =>
    Promise.resolve(
      p.startsWith("name.startsWith")
        ? [
          { m: "wf", n: "report-keeb-wf-sum" },
          { m: "wf", n: "report-keeb-wf-sum-json" },
          { m: "user", n: "report-swamp-method-summary" },
          null,
        ]
        : select?.includes('"k"')
        ? [{ m: "user", s: "profile", n: "alice", k: ["score"] }, null]
        : select?.includes('"w"')
        ? [null, { m: "old", s: "x", n: "y", w: "wf" }]
        : [
          { m: "user", t: "@keeb/user", s: "profile", n: "alice" },
          { m: "old", t: "@keeb/gone", s: "x", n: "y" },
        ],
    );

  const { inventory, skippedTypes } = await gather(swamp, queryData, "cm", [
    "command/shell",
  ]);
  assertEquals(inventory.behaviors, {
    user: "@keeb/user",
    predb: "@keeb/predb",
    sh: "command/shell",
  });
  assertEquals(inventory.workflows[0].runs, [
    "user fetch",
    "predb aired",
    "→ child",
  ]);
  assertEquals(Object.keys(inventory.types).sort(), [
    "@keeb/predb",
    "@keeb/user",
  ]);
  assertEquals(skippedTypes, ["@keeb/gone"]);
  assertEquals(inventory.data[0].k, ["score"]);
  assertEquals(inventory.data[1].k, undefined);
  assertEquals(inventory.data[0].w, undefined);
  assertEquals(inventory.data[1].w, "wf");
  assertEquals(calls.includes("behavior type describe command/shell"), false);
  assertEquals(inventory.reports, [
    {
      name: "@keeb/wf-sum",
      description: "Sum.",
      scope: "workflow",
      owners: ["wf"],
    },
  ]);
});
