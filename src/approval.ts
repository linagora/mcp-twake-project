/**
 * Prior approval of every write, asked by the server itself through MCP elicitation: the client shows
 * the user the exact action and the server acts only on an explicit "accept". Fail closed: a client that
 * cannot ask, a refusal, a timeout or an error means nothing is done.
 */
import { randomBytes } from 'node:crypto';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { asking, BATCH_REF, batchHook, cutsRequests, inFields, plainQuestion, saysYes, written } from './batch/index.js';
import type { Action as Shown, Answer, Detail, Question } from './batch/index.js';
import { seen, seenText } from './seen.js';
import { said, type Words } from './words.js';

export type ApprovalMode = 'elicit' | 'client';
export type Language = 'en' | 'fr';

export class ApprovalUnavailable extends Error {}

export class NotApproved extends Error {
  constructor(readonly outcome: 'decline' | 'cancel') {
    super(outcome);
  }
}

export interface Request {
  action: Words;
  as: string;
  board?: string;
  /**
   * A label, then its value, or several, one a line. Only what is marked as a text has lines: a title or a name may come
   * from anyone, who would add lines to the request.
   */
  details: [label: Words, value: string | string[] | undefined, kind?: 'text'][];
}

/** What an action on a board may be about, as its request says it: in a list, it is named by it. */
const ABOUT: Words[] = ['Task', 'Title', 'Section', 'Label', 'E-mail', 'Invitation', 'Member'];

/** The request in the user's words. */
function asShown(req: Request, lang: Language): Shown {
  const details: Detail[] = [];
  for (const [label, given = '', kind] of [['As', req.as], ['Board', req.board], ...req.details] satisfies Request['details']) {
    const value = [given].flat().map((one) => (kind === 'text' ? seenText(one, lang) : seen(one))).join('\n');
    if (value) details.push([said(label, lang), value]);
  }
  return { title: written(['Twake Project', said(req.action, lang)], lang), details, about: ABOUT.map((label) => said(label, lang)) };
}

export function approvalMessage(req: Request, lang: Language, ref: string): string {
  const { title, details } = asShown(req, lang);
  const footer = `${said('Ref.', lang)} ${ref} · ${said('Accept to do it now, refuse to cancel.', lang)}`;
  // no space left at the end of a label whose value starts on the next line
  return [title, ...details.map((detail) => written(detail, lang).replace(' \n', '\n')), '', footer].join('\n');
}

/** "Bob DURAND <bob@example.com>": a name that could pass for another address, or for several, is between quotes. */
export const person = ({ name, email }: { name?: string | null; email: string }): string =>
  name ? `${/[<>@,;:"]/.test(name) ? JSON.stringify(name) : name} <${email}>` : email;

export class Approver {
  constructor(
    private readonly server: Server,
    readonly mode: ApprovalMode,
    readonly lang: Language,
    private readonly timeoutMs: number,
  ) {}

  /** Resolves when the user accepted; throws NotApproved or ApprovalUnavailable otherwise. */
  async confirm(req: Request): Promise<void> {
    const shown = asShown(req, this.lang);
    // a call approved in a batch whose text did not change goes through; approve_batch describing it stops here
    if (batchHook(() => ({ ...shown, text: approvalMessage(req, this.lang, BATCH_REF) })) === 'approved') return;
    if (this.mode === 'client') return;
    if (!this.server.getClientCapabilities()?.elicitation) {
      throw new ApprovalUnavailable(
        'This MCP client cannot ask the user for approval (no elicitation support), so mcp-twake-project refuses to act. ' +
          'Use a client that supports elicitation, or set TWAKE_PROJECT_APPROVAL=client only if the client itself confirms every write tool with the user.',
      );
    }
    const question = cutsRequests(this.server.getClientVersion())
      ? inFields(shown, this.lang)
      : plainQuestion(approvalMessage(req, this.lang, randomBytes(3).toString('hex')));
    asking();
    const answer = await this.ask(question);
    if (!saysYes(answer, question)) throw new NotApproved(answer.action === 'cancel' ? 'cancel' : 'decline');
  }

  /** Puts a question to the user, one action or a batch: a request that fails, or that nobody answers, is a cancel. */
  async ask(question: Question): Promise<Answer> {
    try {
      const { action, content } = await this.server.elicitInput({ mode: 'form', ...question }, { timeout: this.timeoutMs });
      return { action, content };
    } catch {
      return { action: 'cancel' };
    }
  }
}
