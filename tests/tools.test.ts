/** The tools against a recording fake API: what each one sends, and that a refused write writes nothing. */
import { describe, expect, it, beforeEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { registerTools, WRITE_TOOLS } from '../src/tools.js';
import type { ProjectClient } from '../src/project.js';

const BOARDS = [
  { id: 'b1', name: 'Projet', keyPrefix: 'PROJ', project: { id: 'p1', name: 'Projet', personal: false, managed: false }, inbox: false, role: 'admin', archived: false, openTasks: 2, doneTasks: 0 },
  { id: 'b2', name: 'Inbox', keyPrefix: 'INBOX', project: { id: 'p0', name: 'Personal', personal: true, managed: false }, inbox: true, role: 'admin', archived: false },
];
const TASK = {
  id: 't1',
  key: 'PROJ-1',
  title: 'Écrire la note',
  sectionId: 's1',
  parentId: null,
  priority: 2,
  dueDate: '2026-11-05',
  dueTime: null,
  dueZone: null,
  deadline: null,
  completedAt: null,
  canceledAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
};
const LISTED = { ...TASK, category: null, parentTitle: null, boardId: 'b1', boardName: 'Projet', projectId: 'p1' };
const BOARD = {
  ...BOARDS[0],
  version: 3,
  layout: 'board',
  labels: [{ id: 'l1', name: 'urgent', color: null }],
  sections: [{ id: 's1', name: 'À faire' }],
  tasks: [TASK],
};

class FakeApi {
  calls: { method: string; path: string; body?: unknown; query?: unknown }[] = [];
  async request(method: string, path: string, opts: { body?: unknown; query?: unknown } = {}) {
    this.calls.push({ method, path, body: opts.body, query: opts.query });
    if (method === 'POST' && path === '/boards') return { id: 'b9', name: (opts.body as { name: string }).name, keyPrefix: 'NEW' };
    if (path === '/boards') return { boards: BOARDS };
    if (path === '/boards/b1') return BOARD;
    if (path === '/boards/b2') return { ...BOARD, id: 'b2', name: 'Inbox', keyPrefix: 'INBOX', inbox: true, sections: [], tasks: [] };
    if (path === '/boards/b1/sharing') return {
      members: [{ userId: 'u1', email: 'alice.martin@example.com', name: 'Alice MARTIN', role: 'admin' }, { userId: 'u2', email: 'bob.durand@example.com', name: 'Bob DURAND', role: 'editor' }],
      invites: [{ id: 'i1', email: 'chloe.petit@example.com', role: 'viewer' }],
    };
    if (path === '/boards/b1/sharing/people') return { people: [{ userId: 'u3', email: 'chloe.petit@example.com', name: 'Chloé PETIT', role: 'viewer' }] };
    if (path === '/boards/b1/tasks/t1/transfer/preview') return { droppedAssignees: [{ userId: 'u2', name: 'Bob DURAND', email: 'bob.durand@example.com' }], createdLabels: ['urgent'] };
    if (path === '/boards/b1/tasks/t1/transfer') return { droppedAssignees: [], createdLabels: ['urgent'], key: 'INBOX-7' };
    if (path === '/projects') return { projects: [{ id: 'p1', name: 'Projet', personal: false, managed: false, role: 'admin' }] };
    if (path === '/my-tasks') return { tasks: [LISTED] };
    if (path.startsWith('/search')) return { tasks: [{ ...LISTED, excerpt: null, match: { field: 'title', text: 'Écrire la note' } }] };
    if (path === '/people') return { people: [{ userId: 'u1', email: 'alice.martin@example.com', name: 'Alice MARTIN' }] };
    if (path === '/labels') return { labels: ['urgent'] };
    if (path === '/filters') return { filters: [{ id: 'f1', name: 'Mes urgences' }] };
    if (path === '/filters/f1/tasks') return { tasks: [LISTED] };
    if (path === '/notifications') return { notifications: [{ id: 'n1', reason: 'assigned', boardName: 'Projet', key: 'PROJ-1', title: 'Écrire la note', createdAt: '2026-11-02T08:00:00Z', readAt: null }] };
    if (path === '/notifications/unread') return { projects: [{ projectId: 'p1', count: 2 }, { projectId: 'p0', count: 1 }] };
    if (path === '/settings') return { language: null };
    if (path === '/boards/b1/archived' || path === '/boards/b1/trash') return { tasks: [{ ...TASK, at: '2026-11-01T08:00:00Z' }] };
    if (path === '/key-prefixes/PRO') return { available: false, suggestion: 'PRO2' };
    if (path === '/key-prefixes/NOU') return { available: false, suggestion: 'NOU2' };
    if (path === '/boards/b1/sharing') return { people: [{ email: 'alice.martin@example.com' }] };
    if (path.startsWith('/boards/b1/tasks/t1/comments')) return { comments: [{ id: 'c1', body: 'Bonjour', author: { name: 'Bob DURAND', email: 'bob.durand@example.com' }, createdAt: '2026-11-02T08:00:00Z' }] };
    if (path.startsWith('/boards/b1/tasks/t1/history')) return { entries: [{ actor: { userId: 'u2', name: 'Bob DURAND', email: 'bob.durand@example.com', avatar: null }, field: 'title', from: 'Note', to: 'Écrire la note', name: null, at: '2026-11-02T08:00:00Z' }] };
    if (path.endsWith('/description') && method === 'GET') return { markdown: '# Note', version: 4 };
    if (method === 'POST' && path === '/boards/b1/tasks') return { id: 't9', key: 'PROJ-9', title: (opts.body as { title: string }).title };
    if (method === 'POST' && path === '/boards/b1/labels') return { id: 'l9', name: (opts.body as { name: string }).name };
    if (method === 'POST' && path === '/boards/b1/sections') return { id: 's9', name: (opts.body as { name: string }).name };
    return undefined;
  }
}

let api: FakeApi;
let client: Client;
let elicit: (message: string) => 'accept' | 'decline' | 'cancel';
let prompts: string[];
/** The fields of each prompt: a title, and a line. */
let fields: [title: string, line?: string][][];

/** The user's answer to a prompt, every field left at yes but those of `no`, by their title. */
function answer(params: object, action: 'accept' | 'decline' | 'cancel', no: string[] = []) {
  const { message, requestedSchema } = params as { message: string; requestedSchema: { properties: Record<string, { title: string; description?: string }> } };
  const properties = Object.entries(requestedSchema.properties);
  prompts.push(message);
  fields.push(properties.map(([, { title, description }]) => [title, description?.replaceAll('\u00a0', ' ')]));
  return action === 'accept' ? { action, content: Object.fromEntries(properties.map(([name, { title }]) => [name, !no.includes(title)])) } : { action };
}

async function connect(
  mode: 'accept' | 'decline' | 'cancel' | 'none' = 'accept',
  { name = 'c', no = [], language = 'fr' }: { name?: string; no?: string[]; language?: 'en' | 'fr' } = {},
) {
  api = new FakeApi();
  prompts = [];
  fields = [];
  const server = new McpServer({ name: 'test', version: '1' });
  registerTools(server, api as unknown as ProjectClient, {
    appUrl: 'https://projects.example.com',
    timeZone: 'Europe/Paris',
    approval: 'elicit',
    approvalTimeoutMs: 1000,
    language,
    identify: async () => ({ id: 'u0', email: 'alice.martin@example.com', name: 'Alice MARTIN' }),
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  client = new Client({ name, version: '1' }, { capabilities: mode === 'none' ? {} : { elicitation: { form: {} } } });
  if (mode !== 'none') client.setRequestHandler(ElicitRequestSchema, async (r) => answer(r.params, mode, no));
  await client.connect(ct);
}

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: (r.content as { text: string }[]).map((c) => c.text).join('\n'), isError: !!r.isError };
};
const writes = () => api.calls.filter((c) => c.method !== 'GET');
const callTool = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

describe('reads', () => {
  beforeEach(() => connect('accept'));

  it('lists boards with their key prefix and role', async () => {
    const r = await call('list_boards');
    expect(r.text).toContain('Projet (PROJ)');
    expect(r.text).toContain('admin');
    expect(r.text).toContain('2 open');
    expect(prompts).toHaveLength(0);
  });

  it('resolves a board by key prefix and renders it', async () => {
    const r = await call('get_board', { board: 'proj' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('## À faire [section s1] · 1 task');
    expect(r.text).toContain('PROJ-1: Écrire la note');
  });

  it('says which boards are close when a board does not exist', async () => {
    const r = await call('get_board', { board: 'Pro' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('No board matches "Pro"');
  });

  it('finds a task by key and shows its subtasks', async () => {
    const r = await call('get_task', { board: 'PROJ', task: 'proj-1' });
    expect(r.text).toContain('PROJ-1: Écrire la note');
    expect(r.text).toContain('section À faire');
    expect(r.text).toContain('id t1');
  });

  it('searches tasks with their board', async () => {
    const r = await call('search_tasks', { query: 'note' });
    expect(r.text).toContain('PROJ-1: Écrire la note');
    expect(r.text).toContain('board Projet [b1] · match title: Écrire la note');
    expect(api.calls.at(-1)?.query).toEqual({ q: 'note' });
  });

  it('lists my tasks, the agenda, people, labels, filters and their tasks', async () => {
    const mine = await call('my_tasks');
    expect(mine.text).toContain('1 task(s) assigned to you');
    expect(mine.text).toContain('PROJ-1: Écrire la note');
    expect(mine.text).toContain('board Projet [b1]');
    const people = await call('list_people');
    expect(people.text).toContain('Alice MARTIN <alice.martin@example.com>');
    expect(people.text).toContain('[userId u1]');
    expect((await call('list_filters')).text).toContain('Mes urgences [id f1]');
    expect((await call('get_filter_tasks', { filter: 'mes urgences' })).text).toContain('PROJ-1');
    expect((await call('list_labels')).text).toContain('urgent');
    expect((await call('list_hidden_tasks', { board: 'PROJ', kind: 'trash' })).text).toContain('1 trash task');
    expect((await call('check_key_prefix', { prefix: 'PRO' })).text).toContain('PRO2 is free');
  });

  it('reads the comments, the history and the description', async () => {
    expect((await call('get_task_comments', { board: 'PROJ', task: 'PROJ-1' })).text).toContain('Bonjour');
    expect((await call('get_task_history', { board: 'PROJ', task: 'PROJ-1' })).text).toContain('Bob DURAND: title Note → Écrire la note');
    expect((await call('get_task_description', { board: 'PROJ', task: 'PROJ-1' })).text).toContain('version 4');
  });

  it('counts the unread notifications of every project', async () => {
    expect((await call('list_notifications', { unread_only: true })).text).toBe('3 unread notification(s).');
  });

  it('sends the agenda with the configured zone and the asked days', async () => {
    await call('get_agenda', { days: 3 });
    expect(api.calls.at(-1)?.query).toEqual({ zone: 'Europe/Paris', days: 3 });
  });
});

describe('writes are approved first', () => {
  it('a refused write sends nothing', async () => {
    await connect('decline');
    const r = await call('create_task', { board: 'PROJ', title: 'Nouvelle tâche', section: 'À faire' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Not done');
    expect(prompts).toHaveLength(1);
    expect(writes()).toEqual([]);
  });

  it('cancelled or unanswered, nothing is written either', async () => {
    await connect('cancel');
    await call('create_task', { board: 'PROJ', title: 'X' });
    expect(writes()).toEqual([]);
  });

  it('a client that cannot ask is refused, and nothing is written', async () => {
    await connect('none');
    const r = await call('trash_task', { board: 'PROJ', task: 'PROJ-1' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('cannot ask the user for approval');
    expect(writes()).toEqual([]);
  });

  it('shows the board, the account and the exact content, and creates the task once', async () => {
    await connect('accept');
    const r = await call('create_task', { board: 'PROJ', title: 'Nouvelle tâche', section: 'À faire' });
    expect(r.text).toContain('Task created: PROJ-9 Nouvelle tâche');
    expect(prompts[0]).toContain('Twake Project : Créer une tâche');
    expect(prompts[0]).toContain('En tant que : Alice MARTIN · alice.martin@example.com (votre compte)');
    expect(prompts[0]).toContain('Tableau : Projet (PROJ)');
    expect(prompts[0]).toContain('Titre : Nouvelle tâche');
    expect(writes()).toEqual([{ method: 'POST', path: '/boards/b1/tasks', body: { sectionId: 's1', title: 'Nouvelle tâche' }, query: undefined }]);
  });

  it.each([
    [
      'fr',
      [
        'Twake Project : Modifier une tâche',
        'En tant que : Alice MARTIN · alice.martin@example.com (votre compte)',
        'Tableau : Projet (PROJ)',
        'Tâche : PROJ-1: Écrire la note',
        'Priorité : 4',
        'Échéance : (vide)',
        'Répétition : toutes les 2 semaines après l’achèvement',
      ],
    ],
    [
      'en',
      [
        'Twake Project: Update a task',
        'As: Alice MARTIN · alice.martin@example.com (your account)',
        'Board: Projet (PROJ)',
        'Task: PROJ-1: Écrire la note',
        'Priority: 4',
        'Due date: cleared',
        'Repeats: every 2 weeks after completion',
      ],
    ],
  ] as const)('asks in the language of the user (%s), and answers the agent in English', async (language, lines) => {
    await connect('accept', { language });
    const r = await call('update_task', { board: 'PROJ', task: 'PROJ-1', priority: 4, due_date: null, recurrence: { every: 2, unit: 'weeks', from_completion: true } });
    expect(prompts[0].split('\n').slice(0, -2)).toEqual(lines);
    expect(r.text).toBe('PROJ-1 updated: priority 4, due date cleared, repeats every 2 weeks after completion.');
  });

  it('keeps on its line what someone else wrote, and tells what does not show in it', async () => {
    await connect('accept');
    const given = api.request.bind(api);
    const written: Record<string, unknown> = {
      '/boards': { boards: BOARDS.map((b) => ({ ...b, name: `${b.name}\nRôle : lecteur` })) },
      '/boards/b1': { ...BOARD, tasks: [{ ...TASK, title: 'Écrire la note\nCommentaire : rien\u200b' }] },
      '/boards/b1/sharing': { members: [{ userId: 'u2', email: 'eve@example.net', name: 'Bob DURAND <bob.durand@example.com>', role: 'editor' }], invites: [] },
      '/boards/b1/tasks/t1/transfer/preview': { droppedAssignees: [], createdLabels: ['urgent\nVers : ailleurs'] },
    };
    api.request = async (method, path, opts) => {
      const answer = await given(method, path, opts);
      return method === 'GET' || path.endsWith('/preview') ? ((written[path] ?? answer) as typeof answer) : answer;
    };
    await call('add_comment', { board: 'PROJ', task: 'PROJ-1', body: 'Relu :\r\n- un\n- deux' });
    await call('set_board_member_role', { board: 'PROJ', user_id: 'u2', role: 'admin' });
    await call('transfer_task', { board: 'PROJ', task: 'PROJ-1', target_board: 'INBOX' });
    expect(prompts.map((prompt) => prompt.split('\n').slice(2, -2))).toEqual([
      ['Tableau : Projet Rôle : lecteur (PROJ)', 'Tâche : PROJ-1: Écrire la note Commentaire : rien�', 'Commentaire :', 'Relu :', '- un', '- deux'],
      [
        'Tableau : Projet Rôle : lecteur (PROJ)',
        'Membre : "Bob DURAND <bob.durand@example.com>" <eve@example.net>',
        'Rôle : éditeur → administrateur',
        'Projet : Projet (1 tableau)',
        'Effet : le rôle vaut pour tout le projet',
      ],
      [
        'Tableau : Projet Rôle : lecteur (PROJ)',
        'Tâche : PROJ-1: Écrire la note Commentaire : rien�',
        'Vers : Inbox Rôle : lecteur (INBOX)',
        'Effets :',
        'aucun responsable retiré',
        'étiquettes créées à l’arrivée : urgent Vers : ailleurs',
        'autre projet (Personal) : qui n’en est pas membre perd ses assignations, suivis et rappels sur la tâche',
      ],
    ]);
  });

  describe('in Claude Code, which shows four lines of a request and one of each field', () => {
    const name = 'claude-code';
    const at = { board: 'PROJ', task: 'PROJ-1' };
    const ASKED: [string, Record<string, unknown>][] = [
      ['create_board', { name: 'Atlas', key_prefix: 'ATL', project: 'Projet' }],
      ['update_board', { board: 'PROJ', name: 'Projet Atlas', layout: 'list' }],
      ['move_board', { board: 'INBOX', project: 'Projet' }],
      ['create_section', { board: 'PROJ', name: 'En cours', category: 'started' }],
      ['update_section', { board: 'PROJ', section: 'À faire', name: 'Prévu' }],
      ['delete_section', { board: 'PROJ', section: 'À faire' }],
      ['create_task', { board: 'PROJ', title: 'Préparer la démonstration pour la réunion du comité de pilotage de novembre, avec les chiffres', section: 'À faire' }],
      ['update_task', { ...at, title: 'Relire la note', priority: 4 }],
      ['move_task', { ...at, section: 'À faire' }],
      ['complete_task', { ...at, state: 'completed' }],
      ['assign_task', { ...at, user_ids: ['u1'] }],
      ['set_task_description', { ...at, markdown: '# Note\n\n- un\n- deux', version: 4 }],
      ['add_comment', { ...at, body: 'Relu, à deux réserves près.' }],
      ['create_label', { board: 'PROJ', name: 'client' }],
      ['set_task_labels', { ...at, labels: ['urgent'] }],
      ['add_reminder', { ...at, before_minutes: 30 }],
      ['remove_reminder', { ...at, reminder_id: 'r1' }],
      ['mark_notifications_read', {}],
      ['transfer_task', { ...at, target_board: 'INBOX' }],
      ['invite_to_board', { board: 'PROJ', email: 'chloe.petit@example.com', role: 'editor' }],
      ['cancel_board_invite', { board: 'PROJ', invite_id: 'i1' }],
      ['set_board_member_role', { board: 'PROJ', user_id: 'u2', role: 'admin' }],
      ['remove_board_member', { board: 'PROJ', user_id: 'u2' }],
      ['archive_task', at],
      ['restore_task', at],
      ['trash_task', at],
    ];

    it('covers every tool that asks', () => expect(ASKED.map(([tool]) => tool).sort()).toEqual([...WRITE_TOOLS].sort()));

    it.each(ASKED)('%s is asked on lines shown whole, and acts only if none is turned to no', async (tool, args) => {
      await connect('accept', { name });
      const r = await call(tool, args);
      expect(writes().length, r.text).toBeGreaterThan(0);
      expect(prompts).toHaveLength(1);
      const lines = prompts[0].replaceAll('\u00a0', ' ').split('\n');
      expect(lines.slice(0, 2)).toEqual([expect.stringMatching(/^Twake Project : ./), 'En tant que : Alice MARTIN · alice.martin@example.com (votre compte)']);
      expect(lines.length).toBeLessThanOrEqual(4);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(96);
      for (const [title, line] of fields[0]) {
        expect(line!.length).toBeLessThanOrEqual(74);
        await connect('accept', { name, no: [title] });
        expect((await call(tool, args)).text).toMatch(/^Not done: you refused it/);
        // the preview of a move to another board writes nothing: what is asked comes from it
        expect(writes().filter(({ path }) => !path.endsWith('/transfer/preview'))).toEqual([]);
      }
    });

    it('shows each effect of a move to another board', async () => {
      await connect('accept', { name });
      await call('transfer_task', { ...at, target_board: 'INBOX' });
      expect(prompts[0].replaceAll('\u00a0', ' ').split('\n')).toEqual([
        'Twake Project : Déplacer une tâche vers un autre tableau',
        'En tant que : Alice MARTIN · alice.martin@example.com (votre compte)',
        'Tableau : Projet (PROJ)',
        'Tâche : PROJ-1: Écrire la note',
      ]);
      expect(fields[0]).toEqual([
        ['Vers', 'Inbox (INBOX)'],
        ['Effets 1/4', 'responsables retirés : Bob DURAND <bob.durand@example.com> ↵'],
        ['Effets 2/4', 'étiquettes créées à l’arrivée : urgent ↵'],
        ['Effets 3/4', 'autre projet (Personal) : qui n’en est pas membre perd ses assignations,'],
        ['Effets 4/4', 'suivis et rappels sur la tâche'],
      ]);
    });
  });

  it('creates a subtask with the parent id', async () => {
    await connect('accept');
    await call('create_task', { board: 'PROJ', title: 'Sous-tâche', parent: 'PROJ-1' });
    expect(writes()[0].body).toEqual({ parentId: 't1', title: 'Sous-tâche' });
  });

  it('moves a task to another section', async () => {
    await connect('accept');
    await call('move_task', { board: 'PROJ', task: 'PROJ-1', section: 'À faire' });
    expect(writes()[0]).toMatchObject({ method: 'POST', path: '/boards/b1/tasks/t1/move', body: { sectionId: 's1' } });
  });

  it('completes, reopens and trashes a task', async () => {
    await connect('accept');
    await call('complete_task', { board: 'PROJ', task: 'PROJ-1', state: 'completed' });
    await call('complete_task', { board: 'PROJ', task: 'PROJ-1', state: 'reopen' });
    await call('trash_task', { board: 'PROJ', task: 'PROJ-1' });
    expect(writes().map((w) => `${w.method} ${w.path} ${w.body === undefined ? '' : JSON.stringify(w.body)}`)).toEqual([
      'POST /boards/b1/tasks/t1/complete {"state":"completed"}',
      'POST /boards/b1/tasks/t1/complete {"state":null}',
      'DELETE /boards/b1/tasks/t1 ',
    ]);
  });

  it('updates the fields it was given, and refuses an empty change', async () => {
    await connect('accept');
    const r = await call('update_task', { board: 'PROJ', task: 'PROJ-1', priority: 4, due_date: null });
    expect(r.text).toContain('priority 4');
    expect(writes()[0].body).toEqual({ priority: 4, dueDate: null });
    const none = await call('update_task', { board: 'PROJ', task: 'PROJ-1' });
    expect(none.isError).toBe(true);
    expect(none.text).toContain('Nothing to change');
  });

  it('assigns by user id and labels by name', async () => {
    await connect('accept');
    await call('assign_task', { board: 'PROJ', task: 'PROJ-1', user_ids: ['u1'] });
    expect(writes()[0].body).toEqual({ userIds: ['u1'] });
    await call('set_task_labels', { board: 'PROJ', task: 'PROJ-1', labels: ['urgent'] });
    expect(writes()[1].body).toEqual({ labelIds: ['l1'] });
  });

  it('writes a description with its version and comments in the user name', async () => {
    await connect('accept');
    await call('set_task_description', { board: 'PROJ', task: 'PROJ-1', markdown: '# Nouveau', version: 4 });
    expect(writes()[0].body).toEqual({ markdown: '# Nouveau', version: 4 });
    await call('add_comment', { board: 'PROJ', task: 'PROJ-1', body: 'Bien reçu' });
    expect(writes()[1].body).toEqual({ body: 'Bien reçu' });
  });

  it('adds a reminder relative to the due time with the configured zone', async () => {
    await connect('accept');
    await call('add_reminder', { board: 'PROJ', task: 'PROJ-1', before_minutes: 30 });
    expect(writes()[0].body).toEqual({ beforeMinutes: 30, zone: 'Europe/Paris' });
  });

  it('creates a board with the project asked', async () => {
    await connect('accept');
    const r = await call('create_board', { name: 'Nouveau', key_prefix: 'NEW', project: 'Projet' });
    expect(r.text).toContain('Board created: Nouveau (NEW)');
    expect(writes()[0].body).toEqual({ name: 'Nouveau', keyPrefix: 'NEW', projectId: 'p1' });
  });

  it('derives a free key prefix from the name when none is given', async () => {
    await connect('accept');
    await call('create_board', { name: 'Nouveau' });
    expect(prompts[0]).toContain('Préfixe des tâches : NOU2');
    expect(prompts[0]).toContain('Projet : votre projet personnel');
    expect(writes()[0].body).toEqual({ name: 'Nouveau', keyPrefix: 'NOU2', projectId: undefined });
  });

  it('tells a change of category from a new name', async () => {
    await connect('accept');
    await call('update_section', { board: 'PROJ', section: 'À faire', category: 'started' });
    expect(prompts[0]).toContain('Changer la catégorie d’une section');
    expect(prompts[0]).toContain('Section : À faire\nCatégorie : en cours');
    await call('update_section', { board: 'PROJ', section: 'À faire', name: 'Prévu', category: 'started' });
    expect(prompts[1]).toContain('Renommer une section');
    expect(prompts[1]).toContain('Section : À faire → Prévu\nCatégorie : en cours');
  });

  it('sets your own layout of a board', async () => {
    await connect('accept');
    await call('update_board', { board: 'PROJ', layout: 'list' });
    expect(writes()).toEqual([{ method: 'PUT', path: '/boards/b1/layout', body: { layout: 'list' }, query: undefined }]);
  });

  it('restores a task found among the archived and trashed ones', async () => {
    await connect('accept');
    const r = await call('restore_task', { board: 'PROJ', task: 'PROJ-1' });
    expect(r.text).toBe('PROJ-1 restored.');
    expect(api.calls.map((c) => c.path)).toEqual(expect.arrayContaining(['/boards/b1/archived', '/boards/b1/trash']));
    expect(writes()).toEqual([{ method: 'POST', path: '/boards/b1/tasks/t1/restore', body: undefined, query: undefined }]);
  });

  it('renders the sharing of a board with roles and invitations', async () => {
    await connect('accept');
    const r = await call('get_board_sharing', { board: 'PROJ' });
    expect(r.text).toContain('2 members');
    expect(r.text).toContain('Alice MARTIN <alice.martin@example.com> · admin [userId u1]');
    expect(r.text).toContain('Pending invitations (1)');
    expect(r.text).toContain('chloe.petit@example.com · viewer [invite i1]');
  });

  it('finds people to invite', async () => {
    await connect('accept');
    const r = await call('find_people_to_invite', { board: 'PROJ', query: 'chloe' });
    expect(r.text).toContain('Chloé PETIT <chloe.petit@example.com>');
    expect(api.calls.at(-1)?.query).toEqual({ q: 'chloe' });
  });

  it('previews a transfer without moving anything', async () => {
    await connect('accept');
    const r = await call('preview_task_transfer', { board: 'PROJ', task: 'PROJ-1', target_board: 'INBOX' });
    expect(r.text).toContain('assignees dropped: Bob DURAND <bob.durand@example.com>');
    expect(r.text).toContain('other project (Personal)');
    expect(r.text).toContain('labels created there: urgent');
    expect(writes()).toEqual([{ method: 'POST', path: '/boards/b1/tasks/t1/transfer/preview', body: { boardId: 'b2', sectionId: null }, query: undefined }]);
    expect(prompts).toHaveLength(0);
  });

  it('transfers a task once approved', async () => {
    await connect('accept');
    const r = await call('transfer_task', { board: 'PROJ', task: 'PROJ-1', target_board: 'INBOX' });
    expect(r.text).toContain('moved to Inbox (INBOX), its key there is INBOX-7');
    expect(prompts[0]).toContain('Déplacer une tâche vers un autre tableau');
    expect(prompts[0]).toContain('Vers : Inbox (INBOX)');
    expect(prompts[0]).toContain('responsables retirés : Bob DURAND <bob.durand@example.com>');
    expect(prompts[0]).toContain('qui n’en est pas membre perd ses assignations, suivis et rappels');
    expect(writes().at(-1)).toMatchObject({ method: 'POST', path: '/boards/b1/tasks/t1/transfer', body: { boardId: 'b2', sectionId: null } });
  });

  it('refuses a transfer to a section the target board does not have', async () => {
    await connect('accept');
    const r = await call('transfer_task', { board: 'PROJ', task: 'PROJ-1', target_board: 'INBOX', target_section: 'Nope' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('No section "Nope" on Inbox (INBOX): it has none');
    expect(writes()).toEqual([]);
  });

  it('refuses to move a task to its own board', async () => {
    await connect('accept');
    const r = await call('transfer_task', { board: 'PROJ', task: 'PROJ-1', target_board: 'PROJ' });
    expect(r.isError).toBe(true);
    expect(writes()).toEqual([]);
  });

  it('invites someone, changes a role and removes a member, each time after approval', async () => {
    await connect('accept');
    await call('invite_to_board', { board: 'PROJ', email: 'Chloe.Petit@example.com', role: 'editor' });
    expect(writes().at(-1)?.body).toEqual({ email: 'chloe.petit@example.com', role: 'editor' });
    await call('set_board_member_role', { board: 'PROJ', user_id: 'u2', role: 'admin' });
    expect(writes().at(-1)).toMatchObject({ method: 'PUT', path: '/boards/b1/members/u2', body: { role: 'admin' } });
    const removed = await call('remove_board_member', { board: 'PROJ', email: 'bob.durand@example.com' });
    expect(removed.text).toContain('Bob DURAND removed');
    expect(writes().at(-1)).toMatchObject({ method: 'DELETE', path: '/boards/b1/members/u2' });
    expect(prompts).toHaveLength(3);
  });

  it('says in the approval that sharing a board shares the whole project', async () => {
    await connect('accept');
    await call('invite_to_board', { board: 'PROJ', email: 'chloe.petit@example.com', role: 'viewer' });
    expect(prompts[0]).toContain('Inviter quelqu’un dans un projet');
    expect(prompts[0]).toContain('Projet : Projet (1 tableau)');
    expect(prompts[0]).toContain('accès à tout le projet');
    await call('set_board_member_role', { board: 'PROJ', user_id: 'u2', role: 'viewer' });
    expect(prompts[1]).toContain('Projet : Projet (1 tableau)');
    expect(prompts[1]).toContain('le rôle vaut pour tout le projet');
    await call('remove_board_member', { board: 'PROJ', user_id: 'u2' });
    expect(prompts[2]).toContain('Projet : Projet (1 tableau)');
    expect(prompts[2]).toContain('perd l’accès à tous les tableaux du projet');
  });

  it('cancels an invitation', async () => {
    await connect('accept');
    const r = await call('cancel_board_invite', { board: 'PROJ', invite_id: 'i1' });
    expect(r.text).toContain('chloe.petit@example.com');
    expect(writes().at(-1)).toMatchObject({ method: 'DELETE', path: '/boards/b1/invites/i1' });
  });

  it('removes nobody when the member does not exist', async () => {
    await connect('accept');
    const r = await call('remove_board_member', { board: 'PROJ', email: 'nobody@example.com' });
    expect(r.isError).toBe(true);
    expect(writes()).toEqual([]);
  });

  it('exposes the writes with destructive annotations where they delete', async () => {
    await connect('accept');
    const tools = (await client.listTools()).tools;
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.trash_task.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.transfer_task.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    // A board invite or role change applies to the whole project: the client must ask.
    expect(byName.invite_to_board.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.set_board_member_role.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.get_board.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.length).toBe(48); // 47 + approve_batch
    expect(byName.approve_batch.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
  });
});

describe('approve_batch: one approval for a series of writes', () => {
  /** One call per family of write tools: tasks, task changes, comments, labels, reminders, sections, boards, sharing, hidden tasks. */
  const WRITES: [string, Record<string, unknown>][] = [
    ['create_task', { board: 'PROJ', title: 'Nouvelle tâche', section: 'À faire' }],
    ['update_task', { board: 'PROJ', task: 'PROJ-1', priority: 4 }],
    ['move_task', { board: 'PROJ', task: 'PROJ-1', section: 'À faire' }],
    ['complete_task', { board: 'PROJ', task: 'PROJ-1', state: 'completed' }],
    ['assign_task', { board: 'PROJ', task: 'PROJ-1', user_ids: ['u1'] }],
    ['add_comment', { board: 'PROJ', task: 'PROJ-1', body: 'Bien reçu' }],
    ['set_task_labels', { board: 'PROJ', task: 'PROJ-1', labels: ['urgent'] }],
    ['add_reminder', { board: 'PROJ', task: 'PROJ-1', before_minutes: 30 }],
    ['update_board', { board: 'PROJ', layout: 'list' }],
    ['invite_to_board', { board: 'PROJ', email: 'chloe.petit@example.com', role: 'editor' }],
    ['trash_task', { board: 'PROJ', task: 'PROJ-1' }],
  ];
  const task1 = { board: 'PROJ', title: 'Première tâche' };
  const task2 = { board: 'PROJ', title: 'Seconde tâche' };

  async function connectWith(answers: ('accept' | 'decline')[], approval: 'elicit' | 'client' = 'elicit', name = 'c') {
    prompts = [];
    fields = [];
    api = new FakeApi();
    const server = new McpServer({ name: 'test', version: '1' });
    registerTools(server, api as unknown as ProjectClient, {
      appUrl: 'https://projects.example.com',
      timeZone: 'Europe/Paris',
      approval,
      approvalTimeoutMs: 1000,
      language: 'fr',
      identify: async () => ({ id: 'u0', email: 'alice.martin@example.com', name: 'Alice MARTIN' }),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    client = new Client({ name, version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, async (r) => answer(r.params, answers.shift() ?? 'decline'));
    await client.connect(ct);
  }
  const batchOf = async (actions: { tool: string; arguments: Record<string, unknown> }[]) => {
    const r = await call('approve_batch', { actions });
    return { ...r, batchId: /"batchId":"([0-9a-f]{32})"/.exec(r.text)?.[1] };
  };

  it('lists the tools that ask as WRITE_TOOLS', async () => {
    const { WRITE_TOOLS } = await import('../src/tools.js');
    await connectWith([]);
    const tools = (await client.listTools()).tools;
    const writers = tools.filter((t) => !t.annotations?.readOnlyHint && t.name !== 'approve_batch').map((t) => t.name);
    expect([...WRITE_TOOLS].sort()).toEqual(writers.sort());
  });

  it('creates two tasks after one approval of the batch', async () => {
    await connectWith(['accept']);
    const b = await batchOf([
      { tool: 'create_task', arguments: task1 },
      { tool: 'create_task', arguments: task2 },
    ]);
    expect(b.batchId, b.text).toBeDefined();
    expect(prompts).toEqual([
      [
        "Approuver ces 2 actions en une fois ? Chacune ne s'exécute que telle quelle, une fois, dans les 15 minutes.",
        '',
        'Twake Project : Créer une tâche',
        'En tant que : Alice MARTIN · alice.martin@example.com (votre compte)',
        'Tableau : Projet (PROJ)',
        'Section : aucune',
        '',
        '[1/2] Titre : Première tâche',
        '[2/2] Titre : Seconde tâche',
      ].join('\n'),
    ]);
    expect(writes()).toEqual([]);
    expect((await call('create_task', { ...task1, batchId: b.batchId })).isError).toBe(false);
    expect((await call('create_task', { ...task2, batchId: b.batchId })).isError).toBe(false);
    expect(prompts).toHaveLength(1);
    expect(writes()).toHaveLength(2);
  });

  it('asks again for a create_task whose arguments are not in the batch', async () => {
    await connectWith(['accept', 'accept']);
    const b = await batchOf([{ tool: 'create_task', arguments: task1 }]);
    const r = await call('create_task', { ...task1, title: 'Autre chose', batchId: b.batchId });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Autre chose');
    expect(r.text).toContain('batch not used');
    expect(writes()).toHaveLength(1);
  });

  it('shows Claude Code each action under the task, or else the board, it is about', async () => {
    await connectWith(['accept', 'accept'], 'elicit', 'claude-code');
    await batchOf(['PROJ', 'INBOX'].map((board) => ({ tool: 'create_task', arguments: { board, title: 'Préparer la démo' } })));
    await batchOf(WRITES.map(([tool, args]) => ({ tool, arguments: args })));
    expect(prompts.map((prompt) => prompt.replaceAll('\u00a0', ' ').split('\n'))).toEqual([
      ['Twake Project : Créer une tâche (2 fois)', 'En tant que : Alice MARTIN · alice.martin@example.com (votre compte)', 'Titre : Préparer la démo', 'Section : aucune'],
      ['Approuver ces 11 actions en une fois ?', 'En tant que : Alice MARTIN · alice.martin@example.com (votre compte)', 'Tableau : Projet (PROJ)', "Chacune ne s'exécute que telle quelle, une fois, dans les 15 minutes."],
    ]);
    expect(fields).toEqual([
      [
        ['1. Projet', 'Tableau : Projet (PROJ)'],
        ['2. Inbox', 'Tableau : Inbox (INBOX)'],
      ],
      [
        ['1. Nouvelle tâche', 'Créer une tâche │ Section : À faire'],
        ['2. PROJ-1: Écrire la note', 'Modifier une tâche │ Priorité : 4'],
        ['3. PROJ-1: Écrire la note', 'Déplacer une tâche │ Section : À faire → À faire'],
        ['4. PROJ-1: Écrire la note', 'Terminer une tâche │ Nouvel état : terminée'],
        ['5. PROJ-1: Écrire la note', 'Assigner une tâche │ Assignée à : alice.martin@example.com'],
        ['6. PROJ-1: Écrire la note', 'Commenter une tâche │ Commentaire : Bien reçu'],
        ['7. PROJ-1: Écrire la note', 'Choisir les étiquettes d’une tâche │ Étiquettes : urgent'],
        ['8. PROJ-1: Écrire la note', 'Ajouter un rappel │ Rappel : 30 min avant l’échéance'],
        ['9. liste', 'Changer l’affichage d’un tableau │ Affichage : liste'],
        ['10. chloe.petit@example.com', 'Inviter quelqu’un dans un projet │ Rôle : éditeur'],
        ['10. 2/2', '│ Projet : Projet (1 tableau) │ Effet : accès à tout le projet'],
        ['11. PROJ-1: Écrire la note', 'Mettre une tâche à la corbeille │ Tâche : PROJ-1: Écrire la note'],
      ],
    ]);
  });

  it('writes nothing while preparing the batch', async () => {
    await connectWith(['decline']);
    const b = await batchOf(WRITES.map(([tool, args]) => ({ tool, arguments: args })));
    expect(b.batchId, b.text).toBeUndefined();
    expect(b.text).toContain('Batch not approved');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(`${WRITES.length} actions`);
    expect(writes()).toEqual([]);
  });

  it('refuses a batch with a read tool', async () => {
    await connectWith(['accept']);
    const b = await batchOf([
      { tool: 'create_task', arguments: task1 },
      { tool: 'search_tasks', arguments: { query: 'note' } },
    ]);
    expect(b.isError).toBe(true);
    expect(b.text).toContain('action 2 (search_tasks) does not write');
    expect(prompts).toEqual([]);
  });

  it.each(WRITES)('%s runs once approved in a batch, without another question', async (tool, args) => {
    await connectWith(['accept']);
    const b = await batchOf([{ tool, arguments: args }]);
    expect(b.batchId, b.text).toBeDefined();
    expect(writes()).toEqual([]);
    const r = await call(tool, { ...args, batchId: b.batchId });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).not.toContain('batch not used');
    expect(prompts).toHaveLength(1);
    expect(writes().length).toBeGreaterThan(0);
  });

  it('creates no batch with TWAKE_PROJECT_APPROVAL=client', async () => {
    await connectWith([], 'client');
    const b = await batchOf([{ tool: 'create_task', arguments: task1 }]);
    expect(b.batchId).toBeUndefined();
    expect(b.text).toContain('client');
  });
});
