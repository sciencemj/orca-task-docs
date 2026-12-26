# Task Docs

English | [한국어](README.ko.md)

An [Orca](https://www.onorca.dev) plugin that shows the Markdown task files in your repository as a kanban board and as documents. Agents write tasks and questions as plain files. You answer in the board, the answer is saved next to the task, and the orchestrator is told right away.

![The task board: columns by status, with one decision and three questions waiting](images/cover.png)

Status: first version. Built on Orca 1.4.319, needs 1.4.259 or later. The design and what has been tested are in [docs/design.md](docs/design.md) (Korean).

## What it does

- **Board:** cards by status or by main task (T), filtered by tag, agent or main task. Drag a card to another column to change `status` in its file.
- **Your own columns:** add, rename, recolor, reorder and remove them [on the board](#columns).
- **Documents:** edit the title, status, agent and tags. Task IDs and document links in the text are clickable.
- **Markdown:** documents, questions, options and your own comments are all rendered. Images and HTML pages (charts, for example) from the project show up inside the document.
- **Questions and answers:** answer what an agent asks by choosing one option, choosing several, or writing. You can always add a note or write your own answer instead, and you can comment on any document. "Saved" and "Delivered" are shown separately. If delivery fails or cannot be confirmed, you can send the answer again.
- **Several questions, one message:** decide them in any order, then send every answer together with the bar at the bottom. The orchestrator gets a single message.
- **Back and forward:** the side buttons of your mouse, or `⌘[` and `⌘]` (`Alt+←` and `Alt+→` on Windows and Linux), move through the documents you opened, as in a browser. If Logi Options+ on a Mac handles the buttons, set them to these keys for Orca: its own "Back" and "Forward" are swipes, which do not reach a plugin.
- **Live:** when an agent changes a file, the board follows within a second or two.
- **Old tasks:** a main task that is completely finished (`done`, or a column you marked as finished) and has not changed for 30 days is not loaded. The board says how many there are and has a **Load** button. No file is moved or changed.

The board is in Korean when Orca is, and in English otherwise.

## Screenshots

**Answer in the document.** Pick an option, add a note if you like, and send.

![A question with option A chosen and a note being written below the options](images/answer.png)

**Choose several, or write your own, then send it all at once.** The agent decides the form of each question. Answers take Markdown, with a preview.

![One question with two options chosen, one with a written answer in preview, and a bar that sends all three answers](images/questions.png)

**See what arrived.** Every answer stays in the history, with "Saved" and "Delivered" shown separately.

![The history of a document: three answers, each saved and delivered](images/history.png)

**Read results where the work is.** Tables, images and charts show up inside the task.

![A finished task with a table and a bar chart of save times](images/document.png)

## Access

Task Docs is a `trusted-worker` plugin: it runs its own code with your user account's access to the computer. It uses that to read and write files in `tasks/`, and to open a short background terminal that runs `orca orchestration send` to deliver your answer. It has no analytics and makes no network requests of its own.

## Open a board

1. Load the plugin. Run this in this repository's folder, read the access it lists, then run the command it prints with `--approve`.

   ```sh
   orca plugin dev load .
   ```

2. Create an empty file whose name ends in `.taskboard` in your project, and open it in Orca. Its content is never used.

   ```sh
   touch board.taskboard
   ```

   You can also pick "Task board" from the `+` menu of the tabs.

From any worktree, the board shows `tasks/` in the project's original checkout. **Board from**, at the top right, changes that.

To look around first, open [examples/board.taskboard](examples/board.taskboard) with the `examples` folder as its own project.

## Columns

The board starts with **To do, In progress, Review, Blocked** and **Done**. While you keep those, nothing extra is written.

- **Add:** **+ Add column** at the end of the board.
- **Change:** the **⋯** next to a column's title. Rename it, pick a color, move it left or right, or remove it. You can also drag a column by its title.
- **Finished:** check **Cards here are finished** for the columns that close a task, such as "Cookbook". Old tasks are left out going by these columns. **Done** starts checked.
- **Remove:** cards are never deleted or hidden. Move them to another column as you remove it, or leave their files alone: they then show under **Needs a look**, from where you can drag them out.

Columns can be changed while the board is grouped by status.

![A board with columns of its own, the last one marked as finished](images/columns.png)

The first change writes `tasks/columns.json`, which is meant to be committed with the tasks:

```json
{
  "about": "Columns of the Task Docs board, in order. …",
  "columns": [
    { "status": "Ideas" },
    { "status": "To shop", "color": "#e0a100" },
    { "status": "doing", "name": "Chilling", "color": "#3b82f6" },
    { "status": "Cookbook", "color": "#1f9d55", "closed": true }
  ]
}
```

| Key | |
|---|---|
| `status` | What task files say. **It never changes**, so renaming a column rewrites no task. |
| `name` | The label on the board, when it differs from `status`. |
| `color` | `#rrggbb`. Optional. |
| `closed` | `true` for a column of finished tasks. |

A new column's `status` is the name you give it, spaces and accents included (`status: Sauté and simmer`). Names have up to 40 characters, without `:` or `"`. There can be 30 columns. If the file cannot be read, the board says why, shows the five built-in columns, leaves no old task out and does not write over the file.

Version 0.2.0 and earlier do not read this file: they show cards with other statuses under **Needs a look**.

## How agents write task documents

Put the following in your orchestrator's instructions.

1. Write task documents to `tasks/T<n>/<ID>.md` in the original checkout, as ordinary files. Only the orchestrator edits them. Other agents report results with `worker_done`.
2. A main task is `T<n>`. A subtask is `<role letter><n>-<number>`. The role letters are C coder, D designer, S sound, P planner, B measurement, R review, O orchestrator and U user decision. `C12-1` goes in `tasks/T12/C12-1.md`.
3. Start the file with its properties, each on one line.

   ```markdown
   ---
   id: C12-1
   title: Add a save button
   status: doing
   agent: coder
   tags: [saving, UI]
   run: run_67b0a1039e5e
   ---

   ## Goal

   ## Scope

   ## Result
   ```

   - `status`: read `tasks/columns.json` in the original checkout and use one of its `status` values, exactly as written (not its `name`). If there is no such file: `todo`, `doing`, `review`, `blocked` or `done`.
   - `run`: the Run that receives answers. `orca orchestration run-current` prints it. Without it, answers are saved but not delivered.
4. Ask the user by writing a question in the document, as described [below](#asking-the-user). For a decision that belongs to no other task, create a U document. U documents have no `status`.
5. `<ID>.user.md` holds the user's answers. **Read it, never edit it.** When a `question` has several answers, the last `decision` entry counts.
6. When a message says "The user … in Task Docs", read the file it names and carry on. Ignore an entry number you have already handled.
7. Read a document again right before you edit it, and change only the part you mean to. The user may have changed its status or tags on the board.

### Asking the user

Any task document can hold questions, as many as you like. **The brackets at the end of the heading decide the form of the answer.** A question runs to the next heading of the same or a higher level.

**Choose one**

```markdown
## Question: Where the notice goes [choose one]

Where should the notice show up when saving **fails**?

- A (recommended): One line under the toolbar
  - It never covers the text.
- B: A short message at the bottom right
```

**Choose several**

```markdown
## Question: What the notice says [choose many]

- A (recommended): Why it failed
- B (recommended): A **Try again** button
- C: When the last save worked
```

**Write an answer**

```markdown
## Question: Wording [open answer]

The text is now "Could not save." What would you change?
```

- An option is `- key: description`. Keep the key to a short letter or number. The description can hold Markdown and an indented list. Put `(recommended)` after the key of an option you recommend.
- If a question has several `- key: description` lists, the **last one** is the options.
- Question titles in one document must differ, because answers are matched by title.
- The user can add a note to a choice, or write an answer without choosing. They can also change an answer; the earlier one stays in the history.
- Editing a question or its options makes it wait for an answer again. Leave answered questions alone, and write a new question to ask something else. Other parts of the document can change freely.
- If the form is wrong, the document still shows and the question says why. The user can still write an answer.

Answers are saved in `<ID>.user.md` as below, and the orchestrator gets the same content as a message, along with the questions that are still open. Answers sent together arrive in one message, each with its own entry number.

```markdown
## 2026-12-23T18:08:07+09:00 · decision · 3c350ba8

- question: What the notice says
- form: choose many
- choice: A, B
- choice A: Why it failed
- choice B: A **Try again** button
- question hash: 890c5ade1552d1a1
- document: 0987c24832a7d82c

> Keep the **reason** to one line.
```

An answer written without choosing has `choice: own answer`. A U document can also ask one question the short way, with a `## Options` list and no brackets: see [U12-1.md](examples/tasks/T12/U12-1.md).

In a Korean Orca the plugin writes these files and messages in Korean. It always reads both languages, in documents and in answers.

### What a document can show

Documents, questions, options and comments are GitHub Flavored Markdown: headings, lists, task lists, tables with alignment, quotes, code, links and strikethrough. Task IDs such as `C12-1` become links by themselves. The `title` property is plain text.

**Images** use a path relative to the document.

```markdown
![Save flow](assets/save-flow.png)
```

- png, jpg, gif, webp and svg up to 8 MB. Click to enlarge.
- Files outside the project folder are not opened. If an image cannot be shown, the reason and path appear instead.
- Web images are not loaded; their address is shown as a link. Save the file in the project if it has to be visible.

**HTML pages** use the same syntax as Orca chat, on a line of their own. `file` is relative to the document and `title` is optional.

```text
::orca-visual{file="save-time.html" title="Time per save"}
```

A short page can go straight into a code block, with `orca-visual` after the language.

````markdown
```html orca-visual title="Success rate"
<p style="color:var(--foreground,#171717)">Saves that worked: <b>99.2%</b></p>
```
````

- An `html` block without `orca-visual` stays code.
- Up to 512 KB per file and 8 pages per document.
- Put all styles, scripts and data in the HTML. **The network is blocked, so CDN libraries and web fonts do not work.** Images work only as `data:` addresses.
- Colors have the same names as in Orca chat: `var(--foreground,#171717)`, `var(--muted)`, `var(--border)`, `var(--chart-1)` to `var(--chart-5)` and so on.
- The height follows the content. Do not use `100vh`.
- A page cannot send answers or change tasks. Use a question for that.

Simple tags such as `<br>`, `<kbd>`, `<sub>`, `<sup>`, `<mark>`, `<details>` and `<summary>` work inside text, without attributes. Other tags show as written. Your own comments show images but never run HTML pages.

An English example project is in [examples/tasks](examples/tasks). [C12-2.md](examples/tasks/T12/C12-2.md) has all three forms of question. Korean examples, including every Markdown feature, are in [test/fixtures/tasks](test/fixtures/tasks); `C2-1.md` there is wrong on purpose.

## Development

```sh
orca plugin validate .
orca plugin check .
orca plugin test .
```

There is nothing to install. The Markdown parser, [marked](https://github.com/markedjs/marked) 18.4.4 (MIT), is in `vendor/`. While the plugin is loaded, saved files take effect at once.

| Where | What |
|---|---|
| `src/lang.ts` | Choice of language |
| `src/tasks.ts` | Reading and writing the file format |
| `src/columns.ts` | The columns and `tasks/columns.json` |
| `src/store.ts` | File access, path checks, conflict handling |
| `src/delivery.ts` | Delivery through Orca |
| `src/worker.ts` | Requests from the board |
| `src/markdown.ts` | Markdown to safe elements |
| `src/assets.ts` | Images and HTML files a document names |
| `src/visual.ts` | The sandbox for HTML pages |
| `vendor/` | marked |
| `editor/` | The board and the documents |
| `examples/` | An example project |

## License

[MIT](LICENSE). The bundled marked has [its own license](vendor/marked.LICENSE).
