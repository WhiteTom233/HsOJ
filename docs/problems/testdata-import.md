# Importing test data

The problem editor imports `.in`, `.out`, and `.ans` files from selected files or a directory. It pairs files by relative path and basename, ignoring case; `.out` takes precedence over `.ans` when both exist. Review the resulting file paths and case pairs before saving. Uploads populate the grouped `testdata.files` and `testdata.groups` model described in [Problem statements and test data](testdata.md); imported files are test data, not public attachments.

The saved test data has a combined 1 GiB total file content limit, at most 1,100 files, and at most 500 cases. Files larger than 10 MiB are download-only in the editor. Large data is stored in authenticated 4 MiB chunks, which are hard-deleted when their last reference is removed. Only the creator or site owner can save or inspect a problem’s test data. Public problem APIs expose the Markdown statement, where examples belong, and never expose hidden test data.
