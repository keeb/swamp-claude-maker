# @keeb/claude-maker

Writes a swamp repo's `CLAUDE.md` from scratch, from live state, on every run.
It is an index of commands and pointers, with no prose beyond the fixed job
loop:

```
<description>

## Job loop
## Workflows (compile targets)          every workflow, then every behavior method
When the user asks for <workflow>       run it, then query what its runs wrote
## Catalog contract (what swamp produces)  every data item, its query and fields
## Reference
```

- **Workflows (compile targets).** `swamp workflow run <name>` with its
  `--input` flags (optional flags in brackets, with their defaults) and its
  whole description: the lead paragraph inline, and each later paragraph or
  bullet as a nested bullet. After the workflows comes every behavior method as
  `swamp behavior run <name> <method>` with its arguments, described the same
  way. Behaviors of one type share one line per method (`<a|b|c>`). A type with
  `collapseAt` or more behaviors (default 6) is addressed as `<name>`, with a
  `swamp behavior list <type>` line. Then comes every report this repo has run
  on a behavior, as `swamp report get <report> --model <behavior>`.
- **When the user asks for …** For each workflow that has written data or
  reports:
  1. the run command;
  2. onward, `swamp report get <report> --workflow <name>` for each report run
     on that workflow, then one `swamp data query … --select …` for each data
     spec that the workflow's runs wrote. This uses the `workflowName` recorded
     on the data.
- **Catalog contract.** Every `<behavior>/<data name>` (names shared across
  items collapse to a pattern such as `coverage-<…>`), with the spec
  description, the count, the query that reads it, and its top-level attribute
  names.

- **Reference.** A link to `SWAMP.md` when the repo has one, and the
  type-describe pointer.

Descriptions are never shortened, so whatever a workflow, method, spec or report
says about itself reaches CLAUDE.md. Built-in `@swamp/*` reports, and reports
this repo has never run, are left out.

Behaviors come from definitions and from workflow steps that use direct type
execution, so a repo whose behaviors only exist through workflow runs is still
covered.

## Use

```bash
swamp extension pull @keeb/claude-maker
swamp behavior create @keeb/claude-maker claude-md
swamp behavior edit claude-md   # set globalArguments.description
swamp behavior run claude-md generate                      # overwrites ./CLAUDE.md
swamp behavior run claude-md generate --input dryRun=true  # build only; read it back:
swamp data query 'modelName == "claude-md" && name == "claude-md"' --select content
```

| Argument             | Default                            | Meaning                                         |
| -------------------- | ---------------------------------- | ----------------------------------------------- |
| `path`               | `CLAUDE.md`                        | File to write, relative to the repo root        |
| `dryRun`             | `false`                            | Store the file as data and leave the disk alone |
| global `description` | `A collection of swamp workflows.` | Opening line                                    |
| global `exclude`     | `["command/shell"]`                | Types left out, with their data                 |
| global `collapseAt`  | `6`                                | Behaviors per type before `<name>` is used      |
| global `maxFields`   | `12`                               | Attribute names listed per catalog entry        |
| global `swampBin`    | running swamp                      | `swamp` executable for the read calls           |

## How it reads

The method context has no API that lists workflows, definitions or type schemas.
They come from read-only calls in the repo: `swamp behavior list`,
`swamp workflow search`, `swamp workflow get` and
`swamp behavior type describe`, all with `--json`. Data and its provenance come
from `context.queryData`.
