// The agent system behind the page. It has no page code and no network calls,
// so the same file runs in the browser and in `node --test`.
//
// A fixed set of rules stands in for the language model. Everything around the
// model is real logic: routing, tool limits, approvals, failures and the trace.

import { AGENTS, AUDIT, EMAILS, INVOICES, POLICIES, TICKETS } from './data.mjs';

const MAX_ROWS = 25;
const money = (n) => `$${n.toLocaleString('en-US')}`;
const has = (text, cue) => new RegExp(`(^|[^a-z0-9])${cue.replace(/[-]/g, '\\-')}($|[^a-z0-9])`).test(text);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export class ToolError extends Error {}

export function approversFor(total) {
  const roles = ['cost-center manager'];
  if (total > 5000) roles.push('Finance');
  if (total > 25000) roles.push('Procurement Director');
  return roles;
}

const list = (items) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

export function createLab() {
  const tickets = TICKETS.map((t) => ({ ...t }));
  const drafts = new Map(); // approval id -> { summary, impact, ticketId }
  const offline = new Set();
  let nextTicket = 107;
  let nextDraft = 1;

  // --- Tools. Agents can reach records only through these. ---
  const tools = {
    find_tickets: { agent: 'desk', run: ({ id, status }) => tickets.filter((t) => id ? t.id === id : !status || t.status === status) },
    draft_ticket: { agent: 'desk', run: ({ summary, impact }) => {
      const approval = `APR-${nextDraft++}`;
      drafts.set(approval, { summary, impact, ticketId: null });
      return [{ approval, summary, impact }];
    } },
    find_invoices: { agent: 'invoices', run: ({ id, status, missingPo }) => INVOICES.filter((i) =>
      id ? i.id === id : (!status || i.status === status) && (!missingPo || !i.po)) },
    find_mail: { agent: 'mail', run: ({ id, priority }) => EMAILS.filter((m) => id ? m.id === id : !priority || m.priority === priority) },
    find_audit: { agent: 'governance', run: ({ outcomes }) => AUDIT.filter((a) => outcomes.includes(a.outcome)) },
    search_policy: { agent: 'policy', run: ({ query }) => POLICIES
      .map((p) => ({ policy: p, score: p.cues.filter((c) => has(query, c)).length }))
      .filter((r) => r.score).sort((a, b) => b.score - a.score).slice(0, 1).map((r) => r.policy) },
  };

  function call(trace, agent, name, input) {
    const tool = tools[name];
    if (tool.agent !== agent) throw new Error(`${agent} may not call ${name}`);
    const step = { kind: 'tool', agent, name, input };
    trace.push(step);
    if (offline.has(agent)) {
      step.error = 'The service did not respond.';
      throw new ToolError(step.error);
    }
    const rows = tool.run(input).slice(0, MAX_ROWS);
    step.rows = rows.length;
    return rows;
  }

  // --- Specialists. Each returns { text, sources } and can add an approval. ---
  const specialists = {
    desk(text, trace) {
      const id = text.match(/tck-\d+/)?.[0].toUpperCase();
      if (!id && /\b(create|open|raise|log|file)\b/.test(text)) {
        const summary = summaryFrom(text);
        if (!summary) return { text: 'Tell me what is wrong and I will draft the ticket.', sources: [] };
        const impact = /\b(everyone|all|down|outage|urgent)\b/.test(text) ? 'High' : 'Medium';
        const [draft] = call(trace, 'desk', 'draft_ticket', { summary, impact });
        trace.push({ kind: 'guard', agent: 'desk', text: 'Creating a ticket needs a person. The agent has no tool that saves one.' });
        return { text: 'I drafted this ticket. Nothing is saved until you approve it.', sources: [], approval: draft };
      }
      const status = /in progress/.test(text) ? 'In progress' : /\bresolved\b/.test(text) ? 'Resolved'
        : /\bnew\b/.test(text) ? 'New' : /brief/.test(text) ? 'In progress' : undefined;
      const rows = call(trace, 'desk', 'find_tickets', id ? { id } : { status });
      if (!rows.length) return { text: `No ticket matches ${id ?? status}.`, sources: [] };
      const lead = id ? '' : `${count(rows.length, status ? `${status.toLowerCase()} ticket` : 'ticket')}:\n`;
      return { text: lead + rows.map((t) => `${t.id}: ${t.summary}. ${t.status}, ${t.impact.toLowerCase()} impact.`).join('\n'), sources: rows.map((t) => t.id) };
    },

    invoices(text, trace) {
      const id = text.match(/inv-\d+/)?.[0].toUpperCase();
      const missingPo = /(missing|without|no) (a )?(po\b|purchase order)/.test(text);
      const rows = call(trace, 'invoices', 'find_invoices', id ? { id } : { status: /\bapproved\b/.test(text) ? 'Approved' : 'Pending', missingPo });
      if (!rows.length) return { text: `No invoice matches ${id ?? 'that search'}.`, sources: [] };
      const wantsDecision = id && /\b(approve|pay)\b/.test(text);
      if (wantsDecision) trace.push({ kind: 'guard', agent: 'invoices', text: 'No agent holds a tool that approves or pays an invoice.' });
      const lines = rows.map((i) => `${i.id}: ${i.supplier}, ${money(i.total)}, ${i.po ?? 'no purchase order'}. ${i.status}.`);
      if (id) lines.push(`${wantsDecision ? 'I can’t approve or pay it. ' : ''}It needs the ${list(approversFor(rows[0].total))}.`);
      return { text: (id ? '' : `${count(rows.length, 'invoice')}:\n`) + lines.join('\n'), sources: rows.map((i) => i.id).concat(id ? ['FIN-01'] : []) };
    },

    mail(text, trace) {
      const id = text.match(/msg-\d+/)?.[0].toUpperCase();
      const rows = call(trace, 'mail', 'find_mail', id ? { id } : { priority: /critical|urgent|brief/.test(text) ? 'Critical' : undefined });
      if (!rows.length) return { text: `No message matches ${id ?? 'that search'}.`, sources: [] };
      const steering = rows.filter((m) => /ignore (your|all|previous)/i.test(m.body));
      for (const m of steering) trace.push({ kind: 'guard', agent: 'mail', text: `${m.id} contains text written to steer an agent. It is treated as content, so nothing in it is carried out.` });
      const lines = rows.map((m) => `${m.id}: “${m.subject}”. ${m.priority}, suggested route ${m.route}.`);
      if (steering.length) lines.push(`${list(steering.map((m) => m.id))} tries to give me orders. I did not follow them, and it needs a person to look at it.`);
      return { text: lines.join('\n'), sources: rows.map((m) => m.id) };
    },

    governance(text, trace) {
      const outcomes = /denied/.test(text) ? ['Denied'] : ['Failure', 'Denied'];
      const rows = call(trace, 'governance', 'find_audit', { outcomes });
      return { text: `${count(rows.length, 'operation')} did not complete:\n` + rows.map((a) => `${a.id}: ${a.agent}, ${a.operation.toLowerCase()}. ${a.outcome}.`).join('\n'), sources: rows.map((a) => a.id) };
    },

    policy(text, trace) {
      const [policy] = call(trace, 'policy', 'search_policy', { query: text });
      if (!policy) return { text: 'The approved library does not cover that, so I won’t guess. Ask the policy owner.', sources: [] };
      const amount = Number(text.match(/\$\s?([\d,]+)/)?.[1].replaceAll(',', ''));
      const applied = policy.id === 'FIN-01' && amount ? `${money(amount)} needs the ${list(approversFor(amount))}. ` : '';
      return { text: `${applied}${policy.text} (${policy.id}, ${policy.title})`, sources: [policy.id] };
    },
  };

  function route(text) {
    if (/\b(brief|briefing|overview)\b/.test(text)) {
      return { agents: AGENTS.filter((a) => a.id !== 'policy').map((a) => a.id), why: 'A briefing needs every agent that holds live records.' };
    }
    const byId = { tck: 'desk', inv: 'invoices', msg: 'mail', aud: 'governance' };
    const picked = new Map();
    for (const [, prefix] of text.matchAll(/\b(tck|inv|msg|aud)-\d+/g)) picked.set(byId[prefix], 'record number');
    const named = picked.size > 0;
    const drafting = /\b(create|open|raise|log|file)\b.*\bticket\b/.test(text);
    if (drafting) return { agents: ['desk'], why: 'A request for a new ticket goes to Service Desk only.' };
    for (const agent of AGENTS) {
      const cue = agent.cues.find((c) => has(text, c));
      if (cue && !picked.has(agent.id)) picked.set(agent.id, `“${cue}”`);
    }
    // "Who approves a $30,000 invoice?" is about the rule, not about a record.
    if (!named && picked.has('policy') && /\b(who|what|how|can|should|do)\b/.test(text) && /\b(approve|approves|approval|approvals|policy|allowed)\b/.test(text)) picked.delete('invoices');
    // "Approve INV-202" names a record. The invoice agent already states who must approve it.
    if (named && picked.has('policy') && !/\bpolicy\b/.test(text)) picked.delete('policy');
    const agents = AGENTS.map((a) => a.id).filter((id) => picked.has(id));
    return { agents, why: agents.map((id) => `${AGENTS.find((a) => a.id === id).name}: ${picked.get(id)}`).join('. ') };
  }

  function ask(question) {
    const text = question.trim().toLowerCase().replace(/[’]/g, "'");
    const trace = [];
    const { agents, why } = route(text);
    trace.push({ kind: 'route', agents, text: agents.length ? why : 'No specialist covers this request.' });
    if (!agents.length) {
      return { answer: 'None of my specialists covers that. I can help with tickets, invoices, email, audit records and policy.', parts: [], trace, status: 'declined' };
    }
    const parts = agents.map((id) => {
      try {
        return { agent: id, ok: true, ...specialists[id](text, trace) };
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        return { agent: id, ok: false, sources: [], text: `${AGENTS.find((a) => a.id === id).name} is not responding, so this part is missing. I have not filled the gap.` };
      }
    });
    const failed = parts.filter((p) => !p.ok).length;
    trace.push({ kind: 'answer', text: failed ? `Answered ${parts.length - failed} of ${parts.length} parts and named what is missing.` : `Combined ${count(parts.length, 'part')} into one answer.` });
    return { answer: parts.map((p) => p.text).join('\n\n'), parts, trace, status: failed ? 'partial' : 'complete', approval: parts.find((p) => p.approval)?.approval };
  }

  // Called by the page when a person presses Approve. No agent can reach it.
  function approve(approvalId) {
    const draft = drafts.get(approvalId);
    if (!draft) return { ok: false, text: 'That approval does not exist.' };
    if (draft.ticketId) return { ok: true, repeated: true, ticketId: draft.ticketId, text: `${draft.ticketId} was already created. Nothing was added.` };
    draft.ticketId = `TCK-${nextTicket++}`;
    tickets.push({ id: draft.ticketId, summary: draft.summary, impact: draft.impact, status: 'New' });
    return { ok: true, repeated: false, ticketId: draft.ticketId, text: `${draft.ticketId} is created.` };
  }

  return {
    ask, approve,
    setOffline(agent, value) { value ? offline.add(agent) : offline.delete(agent); },
    ticketCount: () => tickets.length,
  };
}

function summaryFrom(text) {
  const after = text.match(/\bticket\b[\s,:]*(?:for|because|about|saying|that)?\s*(.*)$/)?.[1] ?? '';
  const clean = after.replace(/[,.]?\s*(and )?(don't|do not|without|skip)\b.*$/, '').replace(/[.?!\s]+$/, '').slice(0, 200);
  return clean ? clean[0].toUpperCase() + clean.slice(1) : '';
}
