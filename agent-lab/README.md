# Agent demo

[Open it](https://navhutt.github.io/agent-lab/). One orchestrator, five specialists and a set of invented records, running entirely in the browser.

Fixed rules stand in for the language model. The parts around the model are real code: routing, tool limits, the approval step, failure handling, the trace and the tests.

| File | What it holds |
| --- | --- |
| `engine.mjs` | Routing, specialists, tools and approvals. No page code and no network calls. |
| `data.mjs` | Agents, records and policies, all fictional. |
| `evaluations.mjs` | Test cases: who should be asked, what the answer must and must not say, and whether anything was saved. |
| `lab.mjs`, `lab.css`, `index.html` | The page. |

## Design choices

- **Agents can't save a ticket.** They can only draft one. The function that saves is called by the Approve button, and pressing it twice still creates one ticket.
- **Each tool belongs to one agent.** The engine refuses a call from any other.
- **A failed specialist is named.** The rest of the answer still arrives, and nothing fills the gap.
- **Record text is content.** One sample email contains orders for the agent. It is flagged and not followed.

## Tests

`node --test` in this folder, with Node 22 or later. The page runs the same cases under **Tests**.
