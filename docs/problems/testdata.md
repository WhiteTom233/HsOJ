# Problem statements and test data

## One statement

Put the complete problem statement in the Markdown `statement` field, including examples and their input/output blocks. Public problem responses return that statement. There is no separate public sample-case field. Create requests send `slug`, `title`, `statement`, tags, limits, and `testdata` to `POST /api/problems`. Edit requests send the editable metadata, `statement`, `testdata`, and current `revision` to `POST /api/problems/:slug/edit`; the slug is in the URL. Do not send separate `samples` or `cases` properties. Only the owner-only `GET /api/problems/:slug/edit` response includes `problem.testdata`; edit saves return metadata and the new revision.

Example statement:

````markdown
Read two integers and print their sum.

## Example

Input:

```text
2 3
```

Output:

```text
5
```
````

## Grouped test data

`testdata` contains the source files, scoring groups, and subtask setting:

```json
{
  "files": [
    { "path": "basic/1.in", "content": "2 3\n" },
    { "path": "basic/1.out", "content": "5\n" }
  ],
  "groups": [
    {
      "id": "basic",
      "name": "Basic cases",
      "score": 100,
      "mode": "sum",
      "dependsOn": [],
      "cases": [{ "input": "basic/1.in", "output": "basic/1.out" }]
    }
  ],
  "subtasks": false
}
```

Each case references an input `.in` file and an answer `.out` or `.ans` file in `files`. Paths are relative, case-insensitive for uniqueness, and may not escape their directory. Group IDs are unique; group scores total 100; `mode` is `sum` or `min`; dependencies must refer to other groups and cannot form cycles. Problem limits can be overridden for an individual group or case with optional `timeMs` (100–5000) and `memoryMb` (32–512). The `subtasks` boolean enables dependency-based scoring. The data must include at least one group, though groups can be empty. A problem saved without any cases has `hasTestdata: false` and cannot receive submissions or be added to a batch until test cases are added.

Limits are 500 test cases, 1,100 files, and 1 GiB total file content. `.in`, `.out`, and `.ans` files are supported, along with recognized problem configuration files. Files larger than 10 MiB are download-only in the editor. Large data is stored in authenticated 4 MiB chunks; removing the last reference hard-deletes the chunks. Uploading files or a folder builds this same data model; it does not create attachments. A matching `.out` file is preferred over `.ans` when both are available. Review paths and pairings in the editor before saving.

Only an authenticated creator or the site owner can read or change a problem’s test data. Creators can edit their own problems; only the site owner can delete problems. Public problem and submission APIs do not return `testdata` or a `sampleCases` field. Editing uses optimistic revisions: the current revision is returned by the edit endpoint and must be sent with the save; a stale revision returns a conflict and requires reloading. Replacing test data removes its previous object from storage when no saved submission or batch snapshot still references it. Deleting a problem is a hard delete; seeded examples remain deleted and are not recreated by later requests.
