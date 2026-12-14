# Problem creation and access

Any signed in user can create a problem. Creators can edit their own problems and read or update their test data. The site owner can edit all problems and is the only account that can delete them. The server enforces these rules on every request; frontend controls only reflect the current viewer.

Problem deletion uses `POST /api/problems/:slug/delete` and permanently removes the problem. It cannot be restored, and deleting a seeded example does not cause it to be recreated.

The problem editor supports programming and output only problems, tags, time and memory limits, and grouped hidden test data. Put examples directly in the Markdown statement. Test data stays private in the API. Creators can edit their own problems and manage groups; site owners can edit all problems and upload `.in` files paired with matching `.out` or `.ans` files. When both answer extensions exist, `.out` takes precedence. See [Problem statements and test data](testdata.md) for the data format and limits.

For output only problems, submit one answer as plain text or multiple answers as a JSON string array. The site records the answer with the submission and publishes its result.
