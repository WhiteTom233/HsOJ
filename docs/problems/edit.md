# Problem creation and access

Any signed in user can create a problem. Only the site owner can edit or delete problems, change their visibility, and read or update hidden test data. The server enforces these rules on every request; frontend controls only reflect the current viewer.

Problem deletion uses `POST /api/problems/:slug/delete` and permanently removes the problem. It cannot be restored, and deleting a seeded example does not cause it to be recreated. Hiding a problem removes it from public listings and details; the owner can still open it and restore public visibility.

The problem editor supports programming and output only problems, tags, time and memory limits, and grouped hidden test data. Put examples directly in the Markdown statement. Test data stays private in the API. Owners can manage groups and upload `.in` files paired with matching `.out` or `.ans` files. When both answer extensions exist, `.out` takes precedence. See [Problem statements and test data](testdata.md) for the data format and limits.

For output only problems, submit one answer as plain text or multiple answers as a JSON string array. The site records the answer with the submission and publishes its result.
