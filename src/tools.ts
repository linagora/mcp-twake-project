/** The MCP tools: reads are free, every write is approved by the user first (src/approval.ts). */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Approver, ApprovalUnavailable, NotApproved, person, type ApprovalMode, type Language } from './approval.js';
import type { Board, BoardSummary, ListedTask, Project, ProjectClient, Section, Task } from './project.js';
import { boardDocument, boardLine, projectLine, sectionLine, taskLine, when } from './format.js';
import type { Identity } from './identity.js';
import { installBatch } from './batch/index.js';
import { counted, repeated, said, type Words } from './words.js';

export interface ToolContext {
  appUrl: string;
  timeZone: string;
  approval: ApprovalMode;
  approvalTimeoutMs: number;
  language: Language;
  identify: () => Promise<Identity>;
}

interface SharingMember {
  userId: string;
  email: string;
  name: string | null;
  role: 'viewer' | 'editor' | 'admin';
}
interface SharingInvite {
  id: string;
  email: string;
  role: 'viewer' | 'editor' | 'admin';
}

const ok = (text: string) => ({ content: [{ type: 'text' as const, text }] });
const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

const boardArg = z.string().min(1).describe('Board id (uuid), key prefix (e.g. TES3) or exact name.');
const taskArg = z.string().min(1).describe('Task id (uuid) or key (e.g. TES3-12).');

/** What the user sees when a write is refused, times out or the client cannot ask. */
function refusal(e: unknown, what: string) {
  if (e instanceof NotApproved) {
    return fail(
      e.outcome === 'decline'
        ? `Not done: you refused it, nothing was changed in Twake Project.`
        : `Not done: no answer to the approval request (dismissed, timed out or nobody available), nothing was changed. Do not retry on your own.`,
    );
  }
  if (e instanceof ApprovalUnavailable) return fail(`Not done: ${e.message}`);
  const err = e as Error & { hint?: string };
  return fail(`Error: ${err.message}${err.hint ? `\n${err.hint}` : ''}`);
}

/** The tools that ask through Approver.confirm before writing: the ones approve_batch accepts. */
export const WRITE_TOOLS = [
  'create_board',
  'update_board',
  'move_board',
  'create_section',
  'update_section',
  'delete_section',
  'create_task',
  'update_task',
  'move_task',
  'complete_task',
  'assign_task',
  'set_task_description',
  'add_comment',
  'create_label',
  'set_task_labels',
  'add_reminder',
  'remove_reminder',
  'mark_notifications_read',
  'transfer_task',
  'invite_to_board',
  'cancel_board_invite',
  'set_board_member_role',
  'remove_board_member',
  'archive_task',
  'restore_task',
  'trash_task',
] as const;

export function registerTools(server: McpServer, api: ProjectClient, ctx: ToolContext): void {
  const approver = new Approver(server.server, ctx.approval, ctx.language, ctx.approvalTimeoutMs);
  // approve_batch, and batchId on every write tool: installed before the tools are registered (spec §5)
  installBatch(server, {
    writeTools: WRITE_TOOLS,
    z,
    ask: (question) => approver.ask(question),
    clientMode: () => approver.mode === 'client',
    language: () => approver.lang,
  });

  /** What a request says of its own, in the language of the user. What the agent is answered stays in English. */
  const say = (words: Words, about?: string | number) => said(words, ctx.language, about);

  const as = async (): Promise<string> => {
    const id = await ctx.identify().catch(() => ({}) as Identity);
    return id.email ? say('{} (your account)', `${id.name ? `${id.name} · ` : ''}${id.email}`) : say('your account');
  };

  const boards = async (includeArchived = false): Promise<BoardSummary[]> => {
    const out = await api.request<{ boards: BoardSummary[] }>('GET', '/boards');
    return includeArchived ? out.boards : out.boards.filter((b) => !b.archived);
  };

  /** A board from its id, key prefix or name. Throws with the close matches when it is ambiguous. */
  const board = async (ref: string): Promise<BoardSummary> => {
    const all = await boards(true);
    const lower = ref.trim().toLowerCase();
    const found =
      all.find((b) => b.id === ref) ??
      all.find((b) => b.keyPrefix.toLowerCase() === lower) ??
      all.filter((b) => b.name.toLowerCase() === lower)[0];
    if (found) return found;
    const near = all.filter((b) => b.name.toLowerCase().includes(lower)).slice(0, 8);
    throw Object.assign(new Error(`No board matches "${ref}".${near.length ? ` Close: ${near.map((b) => `${b.name} (${b.keyPrefix})`).join(', ')}.` : ''}`), {
      hint: 'Call list_boards to see the boards and their key prefixes.',
    });
  };

  const detail = (b: BoardSummary): Promise<Board> => api.request<Board>('GET', `/boards/${b.id}`);

  /**
   * The project behind a board and how many boards it holds. Sharing a board
   * shares the whole project (invites and roles are stored per project), so the
   * approval has to say so instead of naming only the board.
   */
  const projectOf = async (b: BoardSummary): Promise<{ name: string; boards: number }> => {
    const all = await boards(true);
    return { name: b.project.name, boards: all.filter((x) => x.project.id === b.project.id).length };
  };
  const projectLabel = (p: { name: string; boards: number }) => `${p.name} (${counted(p.boards, 'board', ctx.language)})`;

  /** An archived or trashed task: GET /boards/:id lists only the visible ones. */
  const hiddenTask = async (b: BoardSummary, ref: string): Promise<Task> => {
    const lists = await Promise.all(['archived', 'trash'].map((kind) => api.request<{ tasks: Task[] }>('GET', `/boards/${b.id}/${kind}`)));
    const all = lists.flatMap((l) => l.tasks ?? []);
    const t = all.find((x) => x.id === ref) ?? all.find((x) => x.key.toLowerCase() === ref.toLowerCase());
    if (!t) throw new Error(`No archived or trashed task "${ref}" in ${b.name}. Call list_hidden_tasks to see them.`);
    return t;
  };

  /** The target of a transfer and what the backend would drop or create, from its preview. */
  const transferPlan = async (a: { board: string; task: string; target_board: string; target_section?: string }) => {
    const [from, to] = await Promise.all([board(a.board), board(a.target_board)]);
    if (to.id === from.id) throw new Error('The task is already on that board.');
    const [{ task: t }, toDetail] = await Promise.all([task(from, a.task), detail(to)]);
    let section: Section | undefined;
    if (a.target_section) {
      section = toDetail.sections.find((x) => x.id === a.target_section || x.name.toLowerCase() === a.target_section!.toLowerCase());
      if (!section) throw new Error(`No section "${a.target_section}" on ${boardLabel(to)}: ${toDetail.sections.map((x) => x.name).join(', ') || 'it has none'}.`);
    }
    const body = { boardId: to.id, sectionId: section?.id ?? null };
    const preview = await api.request<{ droppedAssignees: { name: string | null; email: string | null }[]; createdLabels: string[] }>(
      'POST',
      `/boards/${from.id}/tasks/${t.id}/transfer/preview`,
      { body },
    );
    const dropped = preview.droppedAssignees.map(({ name, email }) => (email ? person({ name, email }) : name || '?'));
    const created = preview.createdLabels;
    const effects = (language: Language) => [
      dropped.length ? said('assignees dropped: {}', language, dropped.join(', ')) : said('no assignee dropped', language),
      created.length ? said('labels created there: {}', language, created.join(', ')) : said('no label created', language),
      ...(from.project.id === to.project.id
        ? []
        : [said('other project ({}): people outside it lose their assignments, follows and reminders on the task', language, to.project.name)]),
    ];
    return { from, to, task: t, body, effects, target: `${boardLabel(to)}${section ? ` · section ${section.name}` : ''}` };
  };

  const listedTask = (r: ListedTask) => `${taskLine(r)}\n  board ${r.boardName} [${r.boardId}]`;

  const task = async (b: BoardSummary, ref: string): Promise<{ board: Board; task: Task }> => {
    const boardDetail = await detail(b);
    const t = boardDetail.tasks.find((x) => x.id === ref) ?? boardDetail.tasks.find((x) => x.key.toLowerCase() === ref.toLowerCase());
    if (!t) throw new Error(`No task "${ref}" in ${b.name}. Call get_board to see its tasks.`);
    return { board: boardDetail, task: t };
  };

  const boardLabel = (b: BoardSummary) => `${b.name} (${b.keyPrefix})`;
  /** A task in an approval, as Twake Project writes it. */
  const taskLabel = (t: { key: string; title: string }) => `${t.key} ${t.title}`;

  // ---------------------------------------------------------------- reads

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description: 'The Twake Project account this server acts as, and how many projects and boards it can see.',
      inputSchema: {},
      annotations: READ,
    },
    async () => {
      try {
        const [id, p, b] = await Promise.all([
          ctx.identify().catch(() => ({}) as Identity),
          api.request<{ projects: Project[] }>('GET', '/projects'),
          boards(),
        ]);
        const name = id.name || id.email || 'unknown user';
        return ok(`${name}${id.email && id.name ? ` <${id.email}>` : ''} on ${ctx.appUrl}\n${p.projects.length} project(s), ${b.length} board(s)`);
      } catch (e) {
        return refusal(e, 'whoami');
      }
    },
  );

  server.registerTool(
    'list_projects',
    { title: 'List projects', description: 'The projects of this account, with the role on each.', inputSchema: {}, annotations: READ },
    async () => {
      try {
        const { projects } = await api.request<{ projects: Project[] }>('GET', '/projects');
        if (!projects.length) return ok('No project.');
        return ok(`${projects.length} project(s):\n${projects.map(projectLine).join('\n')}`);
      } catch (e) {
        return refusal(e, 'list_projects');
      }
    },
  );

  server.registerTool(
    'list_boards',
    {
      title: 'List boards',
      description: 'The boards (one per project by default, plus the personal Inbox), with counts and role. Filter by project or show archived ones.',
      inputSchema: {
        project: z.string().optional().describe('Project id or exact name.'),
        include_archived: z.boolean().optional().describe('Also list archived boards (default false).'),
      },
      annotations: READ,
    },
    async (a: { project?: string; include_archived?: boolean }) => {
      try {
        let list = await boards(a.include_archived ?? false);
        if (a.project) {
          const { projects } = await api.request<{ projects: Project[] }>('GET', '/projects');
          const p = projects.find((x) => x.id === a.project) ?? projects.find((x) => x.name.toLowerCase() === a.project!.toLowerCase());
          if (!p) throw new Error(`No project matches "${a.project}". Call list_projects first.`);
          list = list.filter((b) => b.project.id === p.id);
        }
        if (!list.length) return ok('No board.');
        return ok(`${list.length} board(s):\n${list.map(boardLine).join('\n')}`);
      } catch (e) {
        return refusal(e, 'list_boards');
      }
    },
  );

  server.registerTool(
    'get_board',
    {
      title: 'Read a board',
      description: 'A board in full: sections, tasks (with keys, due dates, assignees, labels), labels and members.',
      inputSchema: { board: boardArg },
      annotations: READ,
    },
    async (a: { board: string }) => {
      try {
        const b = await board(a.board);
        return ok(boardDocument(await detail(b)));
      } catch (e) {
        return refusal(e, 'get_board');
      }
    },
  );

  server.registerTool(
    'get_task',
    {
      title: 'Read a task',
      description: 'One task, its fields, its subtasks and its board/section. Accepts the id or the key (e.g. TES3-12).',
      inputSchema: { board: boardArg, task: taskArg },
      annotations: READ,
    },
    async (a: { board: string; task: string }) => {
      try {
        const b = await board(a.board);
        const { board: bd, task: t } = await task(b, a.task);
        const section = bd.sections.find((s) => s.id === t.sectionId)?.name;
        const subs = bd.tasks.filter((x) => x.parentId === t.id);
        const parent = t.parentId ? bd.tasks.find((x) => x.id === t.parentId) : undefined;
        const lines = [
          `${t.key}: ${t.title}`,
          `board ${boardLabel(b)}${section ? ` · section ${section}` : ''}`,
          `status ${t.completedAt ? 'done' : t.canceledAt ? 'canceled' : 'open'}${t.priority ? ` · priority ${t.priority}` : ''}`,
          when(t) ? `due ${when(t)}` : undefined,
          t.assignees?.length ? `assigned to ${t.assignees.map((p) => `${p.name || p.email} <${p.email}>`).join(', ')}` : undefined,
          t.labels?.length ? `labels ${t.labels.map((l) => l.name).join(', ')}` : undefined,
          t.recurrence ? `repeats every ${t.recurrence.every} ${t.recurrence.unit}${t.recurrence.fromCompletion ? ' from completion' : ''}` : undefined,
          parent ? `parent ${parent.key}: ${parent.title}` : undefined,
          `id ${t.id}${t.sectionId ? ` · section ${t.sectionId}` : ''}`,
          subs.length ? `\nSubtasks (${subs.length}):\n${subs.map((s) => `  ${taskLine(s)}`).join('\n')}` : undefined,
          `\nOpen in Twake Project: ${ctx.appUrl}`,
        ].filter(Boolean);
        return ok(lines.join('\n'));
      } catch (e) {
        return refusal(e, 'get_task');
      }
    },
  );

  server.registerTool(
    'search_tasks',
    {
      title: 'Search tasks',
      description: 'Full-text search on the keys, titles and descriptions of the tasks the account can see.',
      inputSchema: { query: z.string().min(1).describe('Words to look for.') },
      annotations: READ,
    },
    async (a: { query: string }) => {
      try {
        const out = await api.request<{ tasks: (ListedTask & { match: { field: string; text: string } | null })[] }>('GET', '/search', { query: { q: a.query } });
        const list = out.tasks ?? [];
        if (!list.length) return ok(`No task matches "${a.query}".`);
        return ok(
          `${list.length} task(s) matching "${a.query}":\n${list
            .slice(0, 50)
            .map((r) => `${listedTask(r)}${r.match ? ` · match ${r.match.field}: ${r.match.text.replace(/\s+/g, ' ').trim()}` : ''}`)
            .join('\n')}${list.length > 50 ? `\n\n${list.length} total, the first 50 shown.` : ''}`,
        );
      } catch (e) {
        return refusal(e, 'search_tasks');
      }
    },
  );

  server.registerTool(
    'my_tasks',
    {
      title: 'My tasks',
      description: 'The open tasks assigned to the account, across boards.',
      inputSchema: {},
      annotations: READ,
    },
    async () => {
      try {
        const out = await api.request<{ tasks: ListedTask[] }>('GET', '/my-tasks');
        const list = out.tasks ?? [];
        if (!list.length) return ok('No task is assigned to you.');
        return ok(`${list.length} task(s) assigned to you:\n${list.map(listedTask).join('\n')}`);
      } catch (e) {
        return refusal(e, 'my_tasks');
      }
    },
  );

  server.registerTool(
    'get_agenda',
    {
      title: 'Agenda',
      description: 'The tasks scheduled in the next days (due date, deadline or recurring occurrence), grouped by day.',
      inputSchema: {
        days: z.number().int().min(1).max(60).optional().describe('How many days ahead (default 7).'),
        zone: z.string().optional().describe('Time zone (default: USER_TIMEZONE).'),
      },
      annotations: READ,
    },
    async (a: { days?: number; zone?: string }) => {
      try {
        const out = await api.request<{ today: string; tasks: (Task & { category?: string; boardId: string; boardName: string })[] }>('GET', '/agenda', {
          query: { zone: a.zone ?? ctx.timeZone, days: a.days ?? 7 },
        });
        const list = out.tasks ?? [];
        if (!list.length) return ok(`Nothing scheduled in the next ${a.days ?? 7} days (today ${out.today}).`);
        const byDay = new Map<string, typeof list>();
        for (const t of list) {
          const d = (t.dueDate ?? t.deadline ?? out.today)!;
          byDay.set(d, [...(byDay.get(d) ?? []), t]);
        }
        const days = [...byDay.entries()].sort(([x], [y]) => x.localeCompare(y));
        return ok(
          `Agenda from ${out.today} (next ${a.days ?? 7} days, ${a.zone ?? ctx.timeZone}):\n${days
            .map(([d, ts]) => `\n## ${d} · ${ts.length}\n${ts.map((t) => `${taskLine(t)}\n  board ${t.boardName} [${t.boardId}]`).join('\n')}`)
            .join('\n')}`,
        );
      } catch (e) {
        return refusal(e, 'get_agenda');
      }
    },
  );

  server.registerTool(
    'list_people',
    { title: 'List people', description: 'The people who share at least one board with the account, with their user id (needed to assign a task).', inputSchema: {}, annotations: READ },
    async () => {
      try {
        const { people } = await api.request<{ people: { userId: string; email: string; name: string | null }[] }>('GET', '/people');
        if (!people?.length) return ok('Nobody else shares a board with you.');
        return ok(`${people.length} person(s):\n${people.map((p) => `- ${p.name || p.email}${p.name ? ` <${p.email}>` : ''} [userId ${p.userId}]`).join('\n')}`);
      } catch (e) {
        return refusal(e, 'list_people');
      }
    },
  );

  server.registerTool(
    'get_task_comments',
    { title: 'Read the comments', description: 'The comments of a task, oldest first.', inputSchema: { board: boardArg, task: taskArg }, annotations: READ },
    async (a: { board: string; task: string }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        const out = await api.request<{ comments: { id: string; body: string; author?: { name: string | null; email: string }; createdAt: string }[] }>(
          'GET',
          `/boards/${b.id}/tasks/${t.id}/comments`,
        );
        const list = out.comments ?? [];
        if (!list.length) return ok(`${t.key} has no comment.`);
        return ok(`${list.length} comment(s) on ${t.key}:\n${list.map((c) => `- ${c.createdAt} ${c.author ? c.author.name || c.author.email : '?'}: ${c.body}`).join('\n')}`);
      } catch (e) {
        return refusal(e, 'get_task_comments');
      }
    },
  );

  server.registerTool(
    'get_task_history',
    { title: 'Read the history', description: 'The changes recorded on a task, oldest first.', inputSchema: { board: boardArg, task: taskArg }, annotations: READ },
    async (a: { board: string; task: string }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        const out = await api.request<{ entries: { at: string; actor: { name: string | null; email: string | null }; field: string; from: unknown; to: unknown; name: string | null }[] }>(
          'GET',
          `/boards/${b.id}/tasks/${t.id}/history`,
        );
        const list = out.entries ?? [];
        if (!list.length) return ok(`No change recorded on ${t.key}.`);
        const value = (v: unknown) => (v === null || v === undefined || v === '' ? 'none' : typeof v === 'string' ? v : JSON.stringify(v));
        return ok(
          `${list.length} change(s) on ${t.key}:\n${list
            .map((h) => `- ${h.at} ${h.actor.name || h.actor.email || '?'}: ${h.field}${h.name ? ` ${h.name}` : ''} ${value(h.from)} → ${value(h.to)}`)
            .join('\n')}`,
        );
      } catch (e) {
        return refusal(e, 'get_task_history');
      }
    },
  );

  server.registerTool(
    'get_task_description',
    { title: 'Read the description', description: 'The Markdown description of a task and its version (needed to write it back).', inputSchema: { board: boardArg, task: taskArg }, annotations: READ },
    async (a: { board: string; task: string }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        const out = await api.request<{ markdown: string; version: number }>('GET', `/boards/${b.id}/tasks/${t.id}/description`);
        return ok(`${t.key} · version ${out.version}\n\n${out.markdown || '(empty)'}`);
      } catch (e) {
        return refusal(e, 'get_task_description');
      }
    },
  );

  server.registerTool(
    'list_notifications',
    { title: 'Notifications', description: 'The recent notifications (assignment, mention, following, reminder), unread first.', inputSchema: { unread_only: z.boolean().optional() }, annotations: READ },
    async (a: { unread_only?: boolean }) => {
      try {
        if (a.unread_only) {
          const out = await api.request<{ projects: { projectId: string; count: number }[] }>('GET', '/notifications/unread');
          const n = (out.projects ?? []).reduce((s, p) => s + p.count, 0);
          return ok(n ? `${n} unread notification(s).` : 'No unread notification.');
        }
        const out = await api.request<{ notifications: { id: string; reason: string; boardName: string; key: string; title: string; createdAt: string; readAt: string | null }[] }>(
          'GET',
          '/notifications',
        );
        const list = out.notifications ?? [];
        if (!list.length) return ok('No notification.');
        return ok(
          `${list.length} notification(s):\n${list
            .slice(0, 50)
            .map((x) => `- ${x.readAt ? '' : '[unread] '}${x.createdAt} ${x.reason} · ${x.key} ${x.title} (${x.boardName}) [id ${x.id}]`)
            .join('\n')}`,
        );
      } catch (e) {
        return refusal(e, 'list_notifications');
      }
    },
  );

  server.registerTool(
    'list_labels',
    { title: 'List labels', description: 'Every label name used on the account\'s boards.', inputSchema: {}, annotations: READ },
    async () => {
      try {
        const { labels } = await api.request<{ labels: string[] }>('GET', '/labels');
        return ok(labels?.length ? `${labels.length} label(s): ${labels.join(', ')}` : 'No label.');
      } catch (e) {
        return refusal(e, 'list_labels');
      }
    },
  );

  server.registerTool(
    'list_filters',
    { title: 'List filters', description: 'The saved filters (saved task views) of the account.', inputSchema: {}, annotations: READ },
    async () => {
      try {
        const { filters } = await api.request<{ filters: { id: string; name: string }[] }>('GET', '/filters');
        return ok(filters?.length ? `${filters.length} filter(s):\n${filters.map((f) => `- ${f.name} [id ${f.id}]`).join('\n')}` : 'No saved filter.');
      } catch (e) {
        return refusal(e, 'list_filters');
      }
    },
  );

  server.registerTool(
    'get_filter_tasks',
    { title: 'Tasks of a filter', description: 'The tasks matching a saved filter.', inputSchema: { filter: z.string().min(1).describe('Filter id or exact name.') }, annotations: READ },
    async (a: { filter: string }) => {
      try {
        const { filters } = await api.request<{ filters: { id: string; name: string }[] }>('GET', '/filters');
        const f = filters.find((x) => x.id === a.filter) ?? filters.find((x) => x.name.toLowerCase() === a.filter.toLowerCase());
        if (!f) throw new Error(`No filter matches "${a.filter}".`);
        const out = await api.request<{ tasks: ListedTask[] }>('GET', `/filters/${f.id}/tasks`, { query: { zone: ctx.timeZone } });
        const list = out.tasks ?? [];
        return ok(list.length ? `${f.name}: ${list.length} task(s)\n${list.map(listedTask).join('\n')}` : `${f.name}: no task.`);
      } catch (e) {
        return refusal(e, 'get_filter_tasks');
      }
    },
  );

  server.registerTool(
    'list_hidden_tasks',
    {
      title: 'Archived and trashed tasks',
      description: 'The archived tasks or the tasks in the trash of a board.',
      inputSchema: { board: boardArg, kind: z.enum(['archived', 'trash']) },
      annotations: READ,
    },
    async (a: { board: string; kind: 'archived' | 'trash' }) => {
      try {
        const b = await board(a.board);
        const out = await api.request<{ tasks: (Task & { at: string })[] }>('GET', `/boards/${b.id}/${a.kind}`);
        const list = out.tasks ?? [];
        return ok(list.length ? `${list.length} ${a.kind} task(s) in ${boardLabel(b)}:\n${list.map((t) => taskLine(t)).join('\n')}` : `No ${a.kind} task in ${boardLabel(b)}.`);
      } catch (e) {
        return refusal(e, 'list_hidden_tasks');
      }
    },
  );

  server.registerTool(
    'check_key_prefix',
    { title: 'Check a key prefix', description: 'Whether a board key prefix is free, and a suggestion when it is taken.', inputSchema: { prefix: z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/).describe('2 to 10 characters, A-Z and 0-9, starting with a letter.') }, annotations: READ },
    async (a: { prefix: string }) => {
      try {
        const out = await api.request<{ available: boolean; suggestion: string }>('GET', `/key-prefixes/${a.prefix}`);
        return ok(out.available ? `${a.prefix} is free.` : `${a.prefix} is taken: ${out.suggestion} is free.`);
      } catch (e) {
        return refusal(e, 'check_key_prefix');
      }
    },
  );

  server.registerTool(
    'get_board_sharing',
    { title: 'Board sharing', description: 'The members of a board with their role, and the pending invitations.', inputSchema: { board: boardArg }, annotations: READ },
    async (a: { board: string }) => {
      try {
        const b = await board(a.board);
        const out = await api.request<{ members?: SharingMember[]; invites?: SharingInvite[] }>('GET', `/boards/${b.id}/sharing`);
        const members = out.members ?? [];
        const invites = out.invites ?? [];
        const lines = [`${boardLabel(b)} · ${members.length} member${members.length === 1 ? '' : 's'}`];
        for (const m of members) lines.push(`- ${m.name || m.email}${m.name ? ` <${m.email}>` : ''} · ${m.role} [userId ${m.userId}]`);
        if (invites.length) {
          lines.push('', `Pending invitations (${invites.length}):`);
          for (const i of invites) lines.push(`- ${i.email} · ${i.role} [invite ${i.id}]`);
        }
        return ok(lines.join('\n'));
      } catch (e) {
        return refusal(e, 'get_board_sharing');
      }
    },
  );

  server.registerTool(
    'find_people_to_invite',
    {
      title: 'Find people to invite',
      description: 'Search the people of the organisation who could be added to a board, by name or e-mail (two characters at least).',
      inputSchema: { board: boardArg, query: z.string().min(2).max(254) },
      annotations: READ,
    },
    async (a: { board: string; query: string }) => {
      try {
        const b = await board(a.board);
        const out = await api.request<{ people?: (SharingMember & { member?: boolean })[] }>('GET', `/boards/${b.id}/sharing/people`, { query: { q: a.query } });
        const people = out.people ?? [];
        if (!people.length) return ok(`Nobody matches "${a.query}".`);
        return ok(
          `${people.length} person(s):\n${people
            .map((p) => `- ${p.name || p.email}${p.name ? ` <${p.email}>` : ''}${p.member ? ' · already a member' : ''} [userId ${p.userId}]`)
            .join('\n')}`,
        );
      } catch (e) {
        return refusal(e, 'find_people_to_invite');
      }
    },
  );

  // ---------------------------------------------------------------- writes

  server.registerTool(
    'create_board',
    {
      title: 'Create a board',
      description: 'Create a board in a project (the personal Inbox when no project is given).',
      inputSchema: {
        name: z.string().min(1).max(100),
        key_prefix: z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/).optional().describe('Key prefix (1 to 10 characters A-Z 0-9); derived from the name when omitted.'),
        project: z.string().optional().describe('Project id or exact name (default: your personal project).'),
      },
      annotations: WRITE,
    },
    async (a: { name: string; key_prefix?: string; project?: string }) => {
      try {
        let projectId: string | undefined;
        if (a.project) {
          const { projects } = await api.request<{ projects: Project[] }>('GET', '/projects');
          projectId = (projects.find((p) => p.id === a.project) ?? projects.find((p) => p.name.toLowerCase() === a.project!.toLowerCase()))?.id;
          if (!projectId) throw new Error(`No project matches "${a.project}".`);
        }
        let keyPrefix = a.key_prefix;
        if (!keyPrefix) {
          const candidate = a.name.normalize('NFD').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^[0-9]+/, '').slice(0, 3) || 'B';
          const check = await api.request<{ available: boolean; suggestion: string }>('GET', `/key-prefixes/${candidate}`);
          keyPrefix = check.available ? candidate : check.suggestion;
        }
        await approver.confirm({
          action: 'Create a board',
          as: await as(),
          details: [
            ['Name', a.name],
            ['Key prefix', keyPrefix],
            ['Project', a.project ?? say('your personal project')],
          ],
        });
        const b = await api.request<BoardSummary>('POST', '/boards', { body: { name: a.name, keyPrefix, projectId } });
        return ok(`Board created: ${b.name} (${b.keyPrefix}) [id ${b.id}]`);
      } catch (e) {
        return refusal(e, 'create_board');
      }
    },
  );

  server.registerTool(
    'update_board',
    {
      title: 'Rename a board or change its layout',
      description: 'Rename a board, or set how it opens for you (board, list or calendar).',
      inputSchema: {
        board: boardArg,
        name: z.string().min(1).max(100).optional(),
        layout: z.enum(['board', 'list', 'calendar']).optional(),
      },
      annotations: WRITE,
    },
    async (a: { board: string; name?: string; layout?: 'board' | 'list' | 'calendar' }) => {
      try {
        if (!a.name && !a.layout) throw new Error('Give a name or a layout.');
        const b = await board(a.board);
        await approver.confirm({
          action: a.name ? 'Rename a board' : 'Change a board layout',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Name', a.name ? `${b.name} → ${a.name}` : undefined],
            ['Layout', a.layout && say(a.layout)],
          ],
        });
        if (a.name) await api.request('PATCH', `/boards/${b.id}`, { body: { name: a.name } });
        if (a.layout) await api.request('PUT', `/boards/${b.id}/layout`, { body: { layout: a.layout } });
        return ok(`${boardLabel({ ...b, name: a.name ?? b.name })} updated.`);
      } catch (e) {
        return refusal(e, 'update_board');
      }
    },
  );

  server.registerTool(
    'move_board',
    {
      title: 'Move a board to another project',
      description: 'Move a board into another project.',
      inputSchema: { board: boardArg, project: z.string().min(1).describe('Project id or exact name.') },
      annotations: WRITE,
    },
    async (a: { board: string; project: string }) => {
      try {
        const b = await board(a.board);
        const { projects } = await api.request<{ projects: Project[] }>('GET', '/projects');
        const p = projects.find((x) => x.id === a.project) ?? projects.find((x) => x.name.toLowerCase() === a.project.toLowerCase());
        if (!p) throw new Error(`No project matches "${a.project}".`);
        await approver.confirm({
          action: 'Move a board',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Project', `${b.project.name} → ${p.name}`],
          ],
        });
        await api.request('POST', `/boards/${b.id}/move`, { body: { projectId: p.id } });
        return ok(`${boardLabel(b)} moved to ${p.name}.`);
      } catch (e) {
        return refusal(e, 'move_board');
      }
    },
  );

  const sectionOf = async (b: BoardSummary, ref: string) => {
    const bd = await detail(b);
    const s = bd.sections.find((x) => x.id === ref) ?? bd.sections.find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!s) throw new Error(`No section "${ref}" in ${boardLabel(b)}. Call get_board to see the sections.`);
    return { board: bd, section: s };
  };

  server.registerTool(
    'create_section',
    {
      title: 'Create a section',
      description: 'Add a column/section to a board (e.g. "À faire", "En cours", "Terminé").',
      inputSchema: {
        board: boardArg,
        name: z.string().min(1).max(100),
        category: z.enum(['backlog', 'unstarted', 'started', 'completed', 'canceled']).optional().describe('What the section means for the board (default unstarted).'),
        after: z.string().optional().describe('Section id after which to insert it.'),
      },
      annotations: WRITE,
    },
    async (a: { board: string; name: string; category?: 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled'; after?: string }) => {
      try {
        const b = await board(a.board);
        const category = a.category ?? 'unstarted';
        await approver.confirm({
          action: 'Create a section',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Section', a.name],
            ['Category', say(category)],
          ],
        });
        const s = await api.request<Section>('POST', `/boards/${b.id}/sections`, { body: { name: a.name, category, afterId: a.after } });
        return ok(`Section created: ${s.name} [id ${s.id}]`);
      } catch (e) {
        return refusal(e, 'create_section');
      }
    },
  );

  server.registerTool(
    'update_section',
    {
      title: 'Rename a section',
      description: 'Rename a section, or change what it means for the board (backlog, unstarted, started, completed, canceled).',
      inputSchema: {
        board: boardArg,
        section: z.string().min(1),
        name: z.string().min(1).max(100).optional(),
        category: z.enum(['backlog', 'unstarted', 'started', 'completed', 'canceled']).optional(),
      },
      annotations: WRITE,
    },
    async (a: { board: string; section: string; name?: string; category?: 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' }) => {
      try {
        if (!a.name && !a.category) throw new Error('Give a name or a category.');
        const b = await board(a.board);
        const { section } = await sectionOf(b, a.section);
        await approver.confirm({
          action: a.name ? 'Rename a section' : 'Change the category of a section',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Section', a.name ? `${section.name} → ${a.name}` : section.name],
            ['Category', a.category && say(a.category)],
          ],
        });
        const body: Record<string, unknown> = {};
        if (a.name) body.name = a.name;
        if (a.category) body.category = a.category;
        await api.request('PATCH', `/boards/${b.id}/sections/${section.id}`, { body });
        return ok(`Section ${a.name ? `renamed to "${a.name}"` : `category set to ${a.category}`}.`);
      } catch (e) {
        return refusal(e, 'update_section');
      }
    },
  );

  server.registerTool(
    'delete_section',
    {
      title: 'Delete a section',
      description: 'Delete a section; its tasks go to another section or to the end of the board.',
      inputSchema: {
        board: boardArg,
        section: z.string().min(1),
        move_tasks_to: z.string().optional().describe('Section id or name that receives the tasks (default: none, they stay on the board).'),
      },
      annotations: DESTRUCTIVE,
    },
    async (a: { board: string; section: string; move_tasks_to?: string }) => {
      try {
        const b = await board(a.board);
        const { board: bd, section } = await sectionOf(b, a.section);
        const target = a.move_tasks_to ? bd.sections.find((s) => s.id === a.move_tasks_to || s.name.toLowerCase() === a.move_tasks_to!.toLowerCase()) : undefined;
        if (a.move_tasks_to && !target) throw new Error(`No section "${a.move_tasks_to}" to receive the tasks.`);
        const count = bd.tasks.filter((t) => t.sectionId === section.id).length;
        await approver.confirm({
          action: 'Delete a section',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Section', `${section.name} (${counted(count, 'task', ctx.language)})`],
            ['Its tasks go to', target ? target.name : say('no section (they stay on the board)')],
          ],
        });
        await api.request('DELETE', `/boards/${b.id}/sections/${section.id}`, { body: { tasksTo: target?.id ?? null } });
        return ok(`Section "${section.name}" deleted${count ? ` (${count} task${count === 1 ? '' : 's'} ${target ? `moved to ${target.name}` : 'left without a section'})` : ''}.`);
      } catch (e) {
        return refusal(e, 'delete_section');
      }
    },
  );

  server.registerTool(
    'create_task',
    {
      title: 'Create a task',
      description: 'Add a task to a board (or a subtask to a task). Returns its key, e.g. TES3-12.',
      inputSchema: {
        board: boardArg,
        title: z.string().min(1).max(500),
        section: z.string().optional().describe('Section id or name (default: none).'),
        parent: taskArg.optional().describe('Task id or key to create a subtask.'),
      },
      annotations: WRITE,
    },
    async (a: { board: string; title: string; section?: string; parent?: string }) => {
      try {
        const b = await board(a.board);
        const bd = await detail(b);
        let sectionId: string | null = null;
        if (a.section) {
          const s = bd.sections.find((x) => x.id === a.section || x.name.toLowerCase() === a.section!.toLowerCase());
          if (!s) throw new Error(`No section "${a.section}" in ${boardLabel(b)}.`);
          sectionId = s.id;
        }
        let parentId: string | undefined;
        if (a.parent) parentId = (await task(b, a.parent)).task.id;
        await approver.confirm({
          action: a.parent ? 'Create a subtask' : 'Create a task',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Title', a.title],
            ['Section', bd.sections.find((s) => s.id === sectionId)?.name ?? (a.parent ? undefined : say('none'))],
            ['Subtask of', a.parent],
          ],
        });
        const created = await api.request<{ id: string; key: string; title: string }>('POST', `/boards/${b.id}/tasks`, {
          body: parentId ? { parentId, title: a.title } : { sectionId, title: a.title },
        });
        return ok(`Task created: ${created.key} ${created.title} [id ${created.id}]`);
      } catch (e) {
        return refusal(e, 'create_task');
      }
    },
  );

  server.registerTool(
    'update_task',
    {
      title: 'Update a task',
      description: 'Change the title, priority, due date/time, deadline, duration or recurrence of a task. Null clears a field.',
      inputSchema: {
        board: boardArg,
        task: taskArg,
        title: z.string().min(1).max(500).optional(),
        priority: z.number().int().min(1).max(4).nullable().optional().describe('1 low, 2 medium, 3 high, 4 urgent; null clears it.'),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('YYYY-MM-DD, null clears it.'),
        due_time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional().describe('HH:MM, null clears it.'),
        due_zone: z.string().nullable().optional().describe('IANA time zone for the due time.'),
        deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('YYYY-MM-DD, null clears it.'),
        duration_minutes: z.number().int().min(1).max(100_000).nullable().optional(),
        recurrence: z
          .object({ every: z.number().int().min(1).max(1000), unit: z.enum(['days', 'weeks', 'months', 'years']), from_completion: z.boolean().optional() })
          .nullable()
          .optional(),
      },
      annotations: WRITE,
    },
    async (a: {
      board: string;
      task: string;
      title?: string;
      priority?: number | null;
      due_date?: string | null;
      due_time?: string | null;
      due_zone?: string | null;
      deadline?: string | null;
      duration_minutes?: number | null;
      recurrence?: { every: number; unit: 'days' | 'weeks' | 'months' | 'years'; from_completion?: boolean } | null;
    }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        const body: Record<string, unknown> = {};
        // said twice: to the user who is asked, and to the agent
        const changes: [label: Words, value: (language: Language) => string][] = [];
        const show = (v: unknown) => (language: Language) => (v === null ? said('cleared', language) : String(v));
        if (a.title !== undefined) (body.title = a.title), changes.push(['Title', show(`${t.title} → ${a.title}`)]);
        if (a.priority !== undefined) (body.priority = a.priority), changes.push(['Priority', show(a.priority)]);
        if (a.due_date !== undefined) (body.dueDate = a.due_date), changes.push(['Due date', show(a.due_date)]);
        if (a.due_time !== undefined) (body.dueTime = a.due_time), changes.push(['Due time', show(a.due_time)]);
        if (a.due_zone !== undefined) (body.dueZone = a.due_zone), changes.push(['Time zone', show(a.due_zone)]);
        if (a.deadline !== undefined) (body.deadline = a.deadline), changes.push(['Deadline', show(a.deadline)]);
        if (a.duration_minutes !== undefined) {
          body.duration = a.duration_minutes === null ? null : { amount: a.duration_minutes, unit: 'minutes' };
          changes.push(['Duration', show(a.duration_minutes === null ? null : `${a.duration_minutes} min`)]);
        }
        if (a.recurrence !== undefined) {
          body.recurrence = a.recurrence === null ? null : { every: a.recurrence.every, unit: a.recurrence.unit, fromCompletion: a.recurrence.from_completion ?? false };
          const r = a.recurrence;
          changes.push(['Repeats', r ? (language) => repeated(r.every, r.unit, r.from_completion ?? false, language) : show(null)]);
        }
        if (!changes.length) throw new Error('Nothing to change.');
        await approver.confirm({
          action: 'Update a task',
          as: await as(),
          board: boardLabel(b),
          details: [['Task', taskLabel(t)], ...changes.map(([label, value]): [Words, string] => [label, value(ctx.language)])],
        });
        await api.request('PATCH', `/boards/${b.id}/tasks/${t.id}`, { body });
        return ok(`${t.key} updated: ${changes.map(([label, value]) => `${label.toLowerCase()} ${value('en')}`).join(', ')}.`);
      } catch (e) {
        return refusal(e, 'update_task');
      }
    },
  );

  server.registerTool(
    'move_task',
    {
      title: 'Move a task',
      description: 'Move a task to another section of its board (optionally after or before another task).',
      inputSchema: {
        board: boardArg,
        task: taskArg,
        section: z.string().nullable().optional().describe('Section id or name; null for no section.'),
        after: taskArg.optional(),
        before: taskArg.optional(),
      },
      annotations: WRITE,
    },
    async (a: { board: string; task: string; section?: string | null; after?: string; before?: string }) => {
      try {
        const b = await board(a.board);
        const { board: bd, task: t } = await task(b, a.task);
        let sectionId: string | null = t.sectionId;
        if (a.section !== undefined) {
          if (a.section === null || a.section === '') sectionId = null;
          else {
            const s = bd.sections.find((x) => x.id === a.section || x.name.toLowerCase() === a.section!.toLowerCase());
            if (!s) throw new Error(`No section "${a.section}" in ${boardLabel(b)}.`);
            sectionId = s.id;
          }
        }
        const afterId = a.after ? (await task(b, a.after)).task.id : undefined;
        const beforeId = a.before ? (await task(b, a.before)).task.id : undefined;
        await approver.confirm({
          action: 'Move a task',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Task', taskLabel(t)],
            ['Section', [t.sectionId, sectionId].map((id) => bd.sections.find((s) => s.id === id)?.name ?? say('none')).join(' → ')],
            ['After', a.after],
            ['Before', a.before],
          ],
        });
        await api.request('POST', `/boards/${b.id}/tasks/${t.id}/move`, { body: { sectionId, afterId, beforeId } });
        return ok(`${t.key} moved.`);
      } catch (e) {
        return refusal(e, 'move_task');
      }
    },
  );

  server.registerTool(
    'complete_task',
    {
      title: 'Complete, cancel or reopen a task',
      description: 'Mark a task done, canceled, or back to open.',
      inputSchema: { board: boardArg, task: taskArg, state: z.enum(['completed', 'canceled', 'reopen']) },
      annotations: WRITE,
    },
    async (a: { board: string; task: string; state: 'completed' | 'canceled' | 'reopen' }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        const label = a.state === 'reopen' ? 'Reopen a task' : a.state === 'completed' ? 'Complete a task' : 'Cancel a task';
        await approver.confirm({
          action: label,
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Task', taskLabel(t)],
            ['Now', say(a.state === 'reopen' ? 'open' : a.state)],
          ],
        });
        await api.request('POST', `/boards/${b.id}/tasks/${t.id}/complete`, { body: { state: a.state === 'reopen' ? null : a.state } });
        return ok(`${t.key} is now ${a.state === 'reopen' ? 'open' : a.state}.`);
      } catch (e) {
        return refusal(e, 'complete_task');
      }
    },
  );

  server.registerTool(
    'assign_task',
    {
      title: 'Assign a task',
      description: 'Set the assignees of a task (the whole list replaces the previous one; empty unassigns). Use list_people for the user ids.',
      inputSchema: { board: boardArg, task: taskArg, user_ids: z.array(z.string()).max(50).describe('Twake Project user ids (uuid).') },
      annotations: WRITE,
    },
    async (a: { board: string; task: string; user_ids: string[] }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        const { people } = await api.request<{ people: { userId: string; email: string; name: string | null }[] }>('GET', '/people');
        const names = a.user_ids.map((id) => people.find((p) => p.userId === id)?.email ?? id);
        await approver.confirm({
          action: 'Assign a task',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Task', taskLabel(t)],
            ['Assigned to', names.length ? names.join(', ') : say('nobody')],
          ],
        });
        await api.request('PUT', `/boards/${b.id}/tasks/${t.id}/assignees`, { body: { userIds: a.user_ids } });
        return ok(`${t.key} assigned to ${names.length ? names.join(', ') : 'nobody'}.`);
      } catch (e) {
        return refusal(e, 'assign_task');
      }
    },
  );

  server.registerTool(
    'set_task_description',
    {
      title: 'Write a task description',
      description: 'Replace the Markdown description of a task. Read it first with get_task_description: its version is required.',
      inputSchema: { board: boardArg, task: taskArg, markdown: z.string().max(50_000), version: z.number().int().min(0) },
      annotations: WRITE,
    },
    async (a: { board: string; task: string; markdown: string; version: number }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        await approver.confirm({
          action: 'Write a task description',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Task', taskLabel(t)],
            ['Description', a.markdown.length > 800 ? `${a.markdown.slice(0, 800)}… (${say('{} characters', a.markdown.length)})` : a.markdown, 'text'],
          ],
        });
        await api.request('PUT', `/boards/${b.id}/tasks/${t.id}/description`, { body: { markdown: a.markdown, version: a.version } });
        return ok(`Description of ${t.key} written (${a.markdown.length} characters).`);
      } catch (e) {
        return refusal(e, 'set_task_description');
      }
    },
  );

  server.registerTool(
    'add_comment',
    { title: 'Comment a task', description: 'Add a comment to a task, in the user\'s name.', inputSchema: { board: boardArg, task: taskArg, body: z.string().min(1).max(10_000) }, annotations: WRITE },
    async (a: { board: string; task: string; body: string }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        await approver.confirm({
          action: 'Comment a task',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Task', taskLabel(t)],
            ['Comment', a.body, 'text'],
          ],
        });
        await api.request('POST', `/boards/${b.id}/tasks/${t.id}/comments`, { body: { body: a.body } });
        return ok(`Comment added to ${t.key}.`);
      } catch (e) {
        return refusal(e, 'add_comment');
      }
    },
  );

  server.registerTool(
    'create_label',
    { title: 'Create a label', description: 'Create a label on a board.', inputSchema: { board: boardArg, name: z.string().min(1).max(50), color: z.string().optional() }, annotations: WRITE },
    async (a: { board: string; name: string; color?: string }) => {
      try {
        const b = await board(a.board);
        await approver.confirm({ action: 'Create a label', as: await as(), board: boardLabel(b), details: [['Label', a.name], ['Color', a.color]] });
        const l = await api.request<{ id: string; name: string }>('POST', `/boards/${b.id}/labels`, { body: { name: a.name, color: a.color } });
        return ok(`Label created: ${l.name} [id ${l.id}]`);
      } catch (e) {
        return refusal(e, 'create_label');
      }
    },
  );

  server.registerTool(
    'set_task_labels',
    {
      title: 'Set the labels of a task',
      description: 'Replace the labels of a task (empty list removes them all).',
      inputSchema: { board: boardArg, task: taskArg, labels: z.array(z.string()).max(50).describe('Label ids or names.') },
      annotations: WRITE,
    },
    async (a: { board: string; task: string; labels: string[] }) => {
      try {
        const b = await board(a.board);
        const { board: bd, task: t } = await task(b, a.task);
        const ids = a.labels.map((ref) => {
          const l = bd.labels.find((x) => x.id === ref) ?? bd.labels.find((x) => x.name.toLowerCase() === ref.toLowerCase());
          if (!l) throw new Error(`No label "${ref}" on ${boardLabel(b)}. Create it with create_label.`);
          return l.id;
        });
        await approver.confirm({
          action: 'Set the labels of a task',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Task', taskLabel(t)],
            ['Labels', a.labels.length ? a.labels.join(', ') : say('none')],
          ],
        });
        await api.request('PUT', `/boards/${b.id}/tasks/${t.id}/labels`, { body: { labelIds: ids } });
        return ok(`${t.key}: labels ${a.labels.length ? a.labels.join(', ') : 'cleared'}.`);
      } catch (e) {
        return refusal(e, 'set_task_labels');
      }
    },
  );

  for (const [name, action, path, description] of [
    ['archive_task', 'Archive a task', 'archive', 'Remove a task from the board without deleting it (restorable).'],
    ['restore_task', 'Restore a task', 'restore', 'Bring back an archived or trashed task.'],
    ['trash_task', 'Move a task to the trash', '', 'Move a task to the trash (recoverable with restore_task).'],
  ] as const) {
    server.registerTool(
      name,
      { title: action, description, inputSchema: { board: boardArg, task: taskArg }, annotations: DESTRUCTIVE },
      async (a: { board: string; task: string }) => {
        try {
          const b = await board(a.board);
          const t = name === 'restore_task' ? await hiddenTask(b, a.task) : (await task(b, a.task)).task;
          await approver.confirm({ action, as: await as(), board: boardLabel(b), details: [['Task', taskLabel(t)]] });
          const url = `/boards/${b.id}/tasks/${t.id}${path ? `/${path}` : ''}`;
          await api.request(path ? 'POST' : 'DELETE', url);
          return ok(`${t.key} ${name === 'archive_task' ? 'archived' : name === 'restore_task' ? 'restored' : 'moved to the trash'}.`);
        } catch (e) {
          return refusal(e, name);
        }
      },
    );
  }

  server.registerTool(
    'add_reminder',
    {
      title: 'Add a reminder',
      description: 'Remind the user about a task at a given time, or a number of minutes before its due time.',
      inputSchema: {
        board: boardArg,
        task: taskArg,
        at: z.string().optional().describe('ISO date-time with offset, e.g. 2026-11-05T09:00:00+01:00.'),
        before_minutes: z.number().int().min(0).max(525_600).optional().describe('Minutes before the due time (needs a due date).'),
      },
      annotations: WRITE,
    },
    async (a: { board: string; task: string; at?: string; before_minutes?: number }) => {
      try {
        if (!a.at && a.before_minutes === undefined) throw new Error('Give "at" or "before_minutes".');
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        await approver.confirm({
          action: 'Add a reminder',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Task', taskLabel(t)],
            ['Reminder', a.at ?? say('{} min before the due time', a.before_minutes)],
          ],
        });
        await api.request('POST', `/boards/${b.id}/tasks/${t.id}/reminders`, {
          body: a.at ? { at: a.at } : { beforeMinutes: a.before_minutes, zone: ctx.timeZone },
        });
        return ok(`Reminder added on ${t.key}.`);
      } catch (e) {
        return refusal(e, 'add_reminder');
      }
    },
  );

  server.registerTool(
    'remove_reminder',
    {
      title: 'Remove a reminder',
      description: 'Delete a reminder of a task.',
      inputSchema: { board: boardArg, task: taskArg, reminder_id: z.string().min(1) },
      annotations: DESTRUCTIVE,
    },
    async (a: { board: string; task: string; reminder_id: string }) => {
      try {
        const b = await board(a.board);
        const { task: t } = await task(b, a.task);
        await approver.confirm({
          action: 'Remove a reminder',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Task', taskLabel(t)],
            ['Reminder', a.reminder_id],
          ],
        });
        await api.request('DELETE', `/boards/${b.id}/tasks/${t.id}/reminders/${a.reminder_id}`);
        return ok(`Reminder removed from ${t.key}.`);
      } catch (e) {
        return refusal(e, 'remove_reminder');
      }
    },
  );

  server.registerTool(
    'mark_notifications_read',
    { title: 'Mark notifications read', description: 'Mark one notification, or every notification, as read.', inputSchema: { notification_id: z.string().optional() }, annotations: WRITE },
    async (a: { notification_id?: string }) => {
      try {
        await approver.confirm({
          action: 'Mark notifications as read',
          as: await as(),
          details: [['Notifications', a.notification_id ? say('one (id {})', a.notification_id) : say('all')]],
        });
        if (a.notification_id) await api.request('POST', `/notifications/${a.notification_id}/read`);
        else await api.request('POST', '/notifications/read', { body: {} });
        return ok('Notifications marked as read.');
      } catch (e) {
        return refusal(e, 'mark_notifications_read');
      }
    },
  );

  server.registerTool(
    'preview_task_transfer',
    {
      title: 'Preview a transfer',
      description: 'What moving a task to another board would drop or create (assignees who are not on the target board, labels created there), without moving it.',
      inputSchema: { board: boardArg, task: taskArg, target_board: z.string().min(1), target_section: z.string().optional().describe('Section of the target board (default: none).') },
      annotations: READ,
    },
    async (a: { board: string; task: string; target_board: string; target_section?: string }) => {
      try {
        const p = await transferPlan(a);
        return ok([`${p.task.key} → ${p.target}`, ...p.effects('en')].join('\n'));
      } catch (e) {
        return refusal(e, 'preview_task_transfer');
      }
    },
  );

  server.registerTool(
    'transfer_task',
    {
      title: 'Move a task to another board',
      description: 'Move a task and its subtasks to another board (they take new numbers there and keep their old keys). Use preview_task_transfer first.',
      inputSchema: { board: boardArg, task: taskArg, target_board: z.string().min(1), target_section: z.string().optional() },
      annotations: DESTRUCTIVE,
    },
    async (a: { board: string; task: string; target_board: string; target_section?: string }) => {
      try {
        const p = await transferPlan(a);
        await approver.confirm({
          action: 'Move a task to another board',
          as: await as(),
          board: boardLabel(p.from),
          details: [
            ['Task', taskLabel(p.task)],
            ['To', p.target],
            ['Effects', p.effects(ctx.language)],
          ],
        });
        const out = await api.request<{ key: string }>('POST', `/boards/${p.from.id}/tasks/${p.task.id}/transfer`, { body: p.body });
        return ok(`${p.task.key} moved to ${boardLabel(p.to)}, its key there is ${out.key}.`);
      } catch (e) {
        return refusal(e, 'transfer_task');
      }
    },
  );

  server.registerTool(
    'invite_to_board',
    {
      title: 'Invite someone to a project',
      description: 'Send an invitation to share a project (through one of its boards), with a role. The invitation gives access to every board of the project.',
      inputSchema: { board: boardArg, email: z.string().email().max(254), role: z.enum(['viewer', 'editor', 'admin']) },
      annotations: DESTRUCTIVE,
    },
    async (a: { board: string; email: string; role: 'viewer' | 'editor' | 'admin' }) => {
      try {
        const b = await board(a.board);
        const p = await projectOf(b);
        await approver.confirm({
          action: 'Invite someone to a project',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['E-mail', a.email],
            ['Role', say(a.role)],
            ['Project', projectLabel(p)],
            ['Effect', say('the person gets access to every board of this project')],
          ],
        });
        await api.request('POST', `/boards/${b.id}/invites`, { body: { email: a.email.toLowerCase(), role: a.role } });
        return ok(`Invitation sent to ${a.email} (${a.role}) for the project ${p.name}, via ${boardLabel(b)}.`);
      } catch (e) {
        return refusal(e, 'invite_to_board');
      }
    },
  );

  server.registerTool(
    'cancel_board_invite',
    {
      title: 'Cancel an invitation',
      description: 'Cancel a pending invitation to a board.',
      inputSchema: { board: boardArg, invite_id: z.string().min(1).describe('Invite id, from get_board_sharing.') },
      annotations: DESTRUCTIVE,
    },
    async (a: { board: string; invite_id: string }) => {
      try {
        const b = await board(a.board);
        const out = await api.request<{ invites?: SharingInvite[] }>('GET', `/boards/${b.id}/sharing`);
        const invite = (out.invites ?? []).find((i) => i.id === a.invite_id);
        await approver.confirm({
          action: 'Cancel an invitation',
          as: await as(),
          board: boardLabel(b),
          details: [['Invitation', invite ? `${invite.email} (${say(invite.role)})` : a.invite_id]],
        });
        await api.request('DELETE', `/boards/${b.id}/invites/${a.invite_id}`);
        return ok(`Invitation cancelled${invite ? ` for ${invite.email}` : ''}.`);
      } catch (e) {
        return refusal(e, 'cancel_board_invite');
      }
    },
  );

  server.registerTool(
    'set_board_member_role',
    {
      title: 'Change the role of a member',
      description: 'Change the role of a member of a project (through one of its boards). The role applies to every board of the project.',
      inputSchema: { board: boardArg, user_id: z.string().min(1), role: z.enum(['viewer', 'editor', 'admin']) },
      annotations: DESTRUCTIVE,
    },
    async (a: { board: string; user_id: string; role: 'viewer' | 'editor' | 'admin' }) => {
      try {
        const b = await board(a.board);
        const p = await projectOf(b);
        const out = await api.request<{ members?: SharingMember[] }>('GET', `/boards/${b.id}/sharing`);
        const m = (out.members ?? []).find((x) => x.userId === a.user_id);
        await approver.confirm({
          action: 'Change the role of a member',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Member', m ? person(m) : a.user_id],
            ['Role', `${m ? say(m.role) : '?'} → ${say(a.role)}`],
            ['Project', projectLabel(p)],
            ['Effect', say('the role applies to every board of this project')],
          ],
        });
        await api.request('PUT', `/boards/${b.id}/members/${a.user_id}`, { body: { role: a.role } });
        return ok(`${m ? m.name || m.email : a.user_id} is now ${a.role} on the project ${p.name}.`);
      } catch (e) {
        return refusal(e, 'set_board_member_role');
      }
    },
  );

  server.registerTool(
    'remove_board_member',
    {
      title: 'Remove a member from a project',
      description: 'Remove someone from a project (through one of its boards). They lose access to every board of the project.',
      inputSchema: { board: boardArg, user_id: z.string().min(1).optional(), email: z.string().email().optional().describe('Or the e-mail of the member to remove.') },
      annotations: DESTRUCTIVE,
    },
    async (a: { board: string; user_id?: string; email?: string }) => {
      try {
        if (!a.user_id && !a.email) throw new Error('Give a user_id or an email.');
        const b = await board(a.board);
        const p = await projectOf(b);
        const out = await api.request<{ members?: SharingMember[] }>('GET', `/boards/${b.id}/sharing`);
        const m = (out.members ?? []).find((x) => (a.user_id && x.userId === a.user_id) || (a.email && x.email.toLowerCase() === a.email.toLowerCase()));
        if (!m) throw new Error(`Nobody matches ${a.user_id ?? a.email} on ${boardLabel(b)}. Call get_board_sharing.`);
        const self = await ctx.identify().catch(() => ({}) as Identity);
        const isSelf = self.id === m.userId;
        await approver.confirm({
          action: 'Remove a member from a project',
          as: await as(),
          board: boardLabel(b),
          details: [
            ['Member', `${person(m)} (${say(m.role)})`],
            ['Project', projectLabel(p)],
            [
              'Effect',
              say(
                isSelf
                  ? 'you leave this project: you lose access to every board, and your assignments, follows and reminders go'
                  : 'loses access to every board of the project, and their assignments, follows and reminders go',
              ),
            ],
          ],
        });
        await api.request('DELETE', `/boards/${b.id}/members/${m.userId}`);
        return ok(`${m.name || m.email} removed from the project ${p.name}.`);
      } catch (e) {
        return refusal(e, 'remove_board_member');
      }
    },
  );
}
