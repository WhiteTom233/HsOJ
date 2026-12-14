# Problem creation and access

Any signed in user can create a problem. Only the site owner can edit or delete problems, change their visibility, and read or update hidden test data. The server enforces these rules on every request; frontend controls only reflect the current viewer.

Problem deletion uses `POST /api/problems/:slug/delete` and returns the user to the problem list. Hiding a problem removes it from public listings and details. The owner can still open it and restore public visibility.

The problem editor supports programming and output only problems, public examples, tags, time and memory limits, and hidden test cases. Hidden cases stay private in the API. Owners can add cases in the editor or upload `.in` files paired with matching `.out` or `.ans` files. When both answer extensions exist, `.out` takes precedence. File uploads are read in the browser and saved with the problem.

For output only problems, submit one answer as plain text or multiple answers as a JSON string array. The site records the answer with the submission and publishes its result.
