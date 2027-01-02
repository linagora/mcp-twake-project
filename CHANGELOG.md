# Changelog

All notable changes to mcp-twake-project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.0] - 2027-01-02

### Added
- In Claude Code, each action of a list given to `approve_batch` has its own yes or no: some can be refused, and the others approved.
- Agents are told to use `approve_batch` from three writes on, in the instructions of the server, in every write tool, and after three writes approved one by one.

### Changed
- Claude Code shows four lines of an approval prompt and hides the rest, such as the end of a comment. It now gets all of it, each line in a field already at yes. The other clients get the same prompt as before.
- `approve_batch` says once what every action shares, such as the board. An action too long to be read in a list no longer makes the whole list fail: it is left out, and asks on its own. A list that is full is cut, and the agent told to ask again for the rest.
- A list with an action that cannot be done is refused before the user is asked, with all the reasons at once, in the words of the tools.
- `approve_batch` answers the agent in English whatever `USER_LANGUAGE` is, as the other tools do.
- A prompt writes a task as Twake Project does, `ATLAS-12 Write the brief`, without a colon after its key.

### Fixed
- `USER_LANGUAGE=fr` writes the whole approval prompt in French, with the words of Twake Project. Only the board, the account and the last line were: an action, its labels and its effects were in English.
- The prompt says when `update_section` changes the category of a section, which it called a new name, and when `update_task` makes a task repeat after its completion.

## [0.3.1] - 2027-01-02

### Security
- The title of a task, and the name of a board, a section, a label or a member, stay on their line in an approval prompt, and a member's name that could pass for another address is between quotes. They come from other people, who could add lines to the prompt, such as a second `Role:`.
- A prompt tells the characters that do not show or that turn the text around them, as `�`, and the long blanks that would push the rest of a text out of sight.

## [0.3.0] - 2026-11-20

### Added
- `approve_batch` lets an agent have a series of writes approved at once: one approval for the exact list, then each matching call (with `batchId`) runs without a question, once, within 15 minutes; anything else, or anything changed since, asks as usual.
- `mcp-twake-project call <tool>` and `mcp-twake-project tools` call the server's tools from a terminal or a script, with `--arg key=value` or `--json`, the result on stdout and an exit code per outcome. A write typed in a terminal is approved without a question (`--i` asks first); started by an agent it is refused; without a terminal it needs `--yes --as <name>` for a name allowed with `mcp-twake-project allow-unattended <name>`.

## [0.2.2] - 2026-11-11

### Fixed

- `TWAKE_PROJECT_TOKEN_COMMAND` runs through the system shell: `cmd.exe` on Windows, where `/bin/sh` does not exist and the server got no token, and `/bin/sh` on macOS and Linux as before.

## [0.2.1] - 2026-11-03

### Fixed

- The read tools follow the `twake-tasks` API contract: `search_tasks`, `my_tasks`, saved filters, task history, the unread count, the board layout and `restore_task` no longer fail or print wrong values. A refusal gets the hint of its error code, and the command token's result is reused for at least half its lifetime.
- `create_board` derives a free key prefix when none is given, instead of failing on a taken one.
- `transfer_task` is marked destructive, and its approval lists the assignees it drops and the labels it creates.

### Changed

- Sharing writes name the project they act on: invites and roles are stored per project, so the approval says how many boards it holds and what the person gains or loses. `invite_to_board` and `set_board_member_role` carry `destructiveHint`, so a client that only confirms destructive tools asks first. Removing yourself warns that you lose your assignments, follows and reminders.

## [0.2.0] - 2026-11-02

### Added
- `transfer_task` and `preview_task_transfer`: move a task and its subtasks to another board, after seeing what would be dropped (assignees who are not members of the target board) or created there (labels by name).
- Sharing: `get_board_sharing` (members with their role, pending invitations), `find_people_to_invite`, `invite_to_board`, `cancel_board_invite`, `set_board_member_role`, `remove_board_member`. Twake Project shares a board through its project: a personal project, or a project managed by a Twake Space, stays private, and the server explains the HTTP 403 it then gets.
- `get_board_sharing` renders members and invitations instead of raw JSON.

### Changed
- 47 tools (21 read-only, 26 writes approved by the user).

## [0.1.0] - 2026-11-02

### Added

- First release, on the Twake Project backend API (linagora/twake-tasks), acting as the user with an OIDC access token carrying the audience `twake-projects` (`TWAKE_PROJECT_TOKEN_COMMAND`, `TWAKE_PROJECT_TOKEN_FILE` or `TWAKE_PROJECT_TOKEN`).
- Prior approval of every write by the user, asked by the server itself through MCP elicitation (`TWAKE_PROJECT_APPROVAL=elicit`, the default): exact action, identity, board, task and content, unique reference; fails closed. `TWAKE_PROJECT_APPROVAL=client` leaves it to the MCP client. Prompts in English or French (`USER_LANGUAGE`).
- Read tools (19): `whoami`, `list_projects`, `list_boards`, `get_board`, `get_task`, `search_tasks`, `my_tasks`, `get_agenda`, `list_people`, `get_task_comments`, `get_task_history`, `get_task_description`, `list_notifications`, `list_labels`, `list_filters`, `get_filter_tasks`, `list_hidden_tasks` (archived, trash), `check_key_prefix`, `get_board_sharing`.
- Write tools (21, each approved first): `create_board`, `update_board`, `move_board`, `create_section`, `update_section`, `delete_section`, `create_task`, `update_task`, `move_task`, `complete_task`, `assign_task`, `set_task_description`, `add_comment`, `create_label`, `set_task_labels`, `archive_task`, `restore_task`, `trash_task`, `add_reminder`, `remove_reminder`, `mark_notifications_read`.
- Boards and tasks are found by name, key prefix, key or id; an ambiguous or missing name answers with the close matches.
- `mcp-twake-project check` tests the configuration.

### Tests

- Unit tests for the configuration, the approval prompts and the formatting.
- The 40 tools against a recording fake API: what each one sends, and that a refused, cancelled or unsupported approval writes nothing.
- End-to-end test of the built server over stdio against a fake Twake Project API and a fake identity provider.
- Live script `scripts/live.mjs`: reads, one refused write, then writes accepted and undone, in a real test board.
