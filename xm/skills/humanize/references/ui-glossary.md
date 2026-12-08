# Glossary Draft (`ui glossary`)

`ui glossary` drafts the project glossary, `.xm/ui-glossary.json`, from the
strings a codebase already shows. It judges no string and edits no source file.
It writes the glossary only after the user approves the draft.

Load `ui-meaning.md` and the language file first. This file reuses their
steps and adds only what a draft needs.

## Why a draft step

`ui` mode reads the glossary first, before the app's own names and before any
field reference (`## Field terms` in `ui-meaning.md`). A confirmed entry is
therefore the strongest evidence a later run sees. A wrong entry does more harm than a
missing one: it turns a word-by-word rendering into the approved name, and S1-11
stops catching it. Every rule below protects that order.

## Steps

1. **Scope.** Take the paths the user named, or the UI sources of the whole
   project when none were named. Name the sources you read.
2. **Collect.** Extract user-visible strings as `## Input from a codebase` in
   `ui-meaning.md` describes, and build the term inventory as
   `## Term inventory` describes. Keep, for every name, where it appears and the
   code value it is bound to.
3. **Pick candidates.** A concept becomes an entry when one of these holds:
   - it appears under two or more names;
   - it is a field term: the English original or a code identifier has a meaning
     in the field (`upstream`, `window_scale`, `attach`);
   - it is an app term: one name for one concept on two or more screens or files.

   Leave out words the default glossary in the language file already covers, and
   words that appear on one screen only and are not field terms. Fewer entries
   with evidence beat a long list.
4. **Judge each current name before you propose it.** Run S1-11 (`## Field
   terms` in `ui-meaning.md`) on every name the app uses for the concept.
   - A name that renders the English original word by word (`위 지점` for
     `upstream`, `창 배율` for `window scale`) never becomes the value. Put it
     in `avoid`.
   - A name that passes S1-11 and is the only name the app uses becomes the
     proposed value, with its locations as evidence.
   - A name you cannot clearly place on either side (`상류` for `upstream`:
     a word-by-word rendering, or a word the field also uses?) does not become
     the value either. Propose no value, keep the name out of `avoid`, and ask
     which term the team uses. A doubt you mention beside a proposed value
     still reads as a proposal.
   - When the app uses two or more names that pass S1-11 (`규칙` and `룰`),
     propose a value only when step 5 evidence picks one. The majority count
     is not that evidence. Otherwise ask.
5. **Propose a value only from evidence**, in this order: an explicit team
   decision the user points to or a decision record that names the choice; the
   name the app already uses and that passes step 4; a field reference cited in
   the evidence column. Korean prose in the project's own docs that merely uses a
   word is not evidence, because the same generator may have written it.
6. **Mark what the user has not confirmed.** Every entry starts with
   `"note": "미확정"` (`"unconfirmed"` for an English glossary) and lists the
   candidate names in the note. Remove the mark only for entries the user
   confirms while reviewing the draft. `ui` mode uses an unconfirmed entry
   (`미확정` or `unconfirmed`) only as a candidate: it does not override the
   default glossary, and a name settled in the copy or a cited field reference
   wins over it. Its `avoid` list still applies. See `## Field terms` in
   `ui-meaning.md` and the glossary section of the language file.
7. **`avoid` holds observed variants only.** List the word-by-word renderings
   you found for that concept in this codebase, and the names the user retires
   while reviewing the draft. Do not add words that could appear. Another
   candidate the user has not ruled out (`룰` beside `규칙`, `장애` beside
   `인시던트`) is not a variant to avoid: list it among the candidates in
   `note`. `ui` mode checks every `avoid` hit as a suspect, so an early entry
   makes the team's own word a suspect on every run.
8. **Ask for the audience.** Do not set `"$audience"` yourself. Show the
   evidence (who the README says uses the tool, how many field terms the strings
   keep in English) and a recommended value, and ask once together with the open
   entries.

## Draft format

Key each entry by the English original or the code identifier, in lower case,
as the language file's example does. Write the user-visible name in the field
for the UI's language: `ko` for Korean, `en` for English.

Show the draft before writing anything:

1. One line: the sources read, the number of strings collected, and that no file
   was changed.
2. A table, one row per entry: key, proposed value, `avoid`, evidence
   (`path:line` locations, decision record, or cited reference), status
   (`미확정` or confirmed).
3. The questions: the audience, and each entry whose value the evidence could
   not decide, with its candidates.
4. The JSON that would be written.

## Writing the file

- Write `.xm/ui-glossary.json` only after the user approves the draft or an
  edited version of it.
- When the file exists, never overwrite it. Show the entries to add and every
  conflict with an existing entry, and change an existing entry only when the
  user approves that change.
- Keep the file's existing key order and add new entries at the end.
- When `.xm/` is ignored by git, say that the glossary will not reach other
  sessions or machines until it is tracked (for example `/.xm/*` with
  `!/.xm/ui-glossary.json` in `.gitignore`). Do not edit `.gitignore` or
  `AGENTS.md` unless the user asks.

## Common Rationalizations

| Excuse | Reality |
|--------|---------|
| "The app already uses this name everywhere, so it goes in as the value." | Consistency is not correctness. `위 지점` was consistent and still a calque. Run S1-11 first; a calque goes to `avoid`. |
| "The docs folder uses this word, so the team chose it." | Docs written by the same generator repeat its calques. Only a decision that names the choice, or the user, settles a value. |
| "The draft is obviously right, so I can drop `미확정`." | Dropping the mark makes the entry outrank every other source in later runs. Only the user's confirmation removes it. |
| "This is a network tool, so the audience is expert." | The audience changes which rules apply to every string. Show the evidence and ask. |
| "It might be a calque, but the app uses it, so I'll propose it and mention the doubt." | The user approves proposed values by default. A doubtful name gets no value and goes to the questions. |
| "`룰` lost to `규칙`, so it goes in `avoid`." | Only the user retires a name. Until then it is a candidate in `note`, not a defect. |
| "More entries make the glossary more useful." | Every entry is evidence later runs trust without checking. Add only concepts with a conflict, a field meaning, or use on two screens. |
| "The file exists but is outdated, so I rewrite it." | Existing entries record decisions. Show additions and conflicts and wait for approval. |
