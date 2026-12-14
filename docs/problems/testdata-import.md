# Hidden test case uploads

The problem editor accepts multiple `.in`, `.out`, and `.ans` files, or a directory selection. Files are paired by relative path and basename: `cases/1.in` pairs with `cases/1.out` or `cases/1.ans` in the same directory. `.out` takes precedence when both answer files exist. Pairing is case insensitive; duplicate or incomplete pairs are shown in the import preview and skipped.

The browser reads selected files as UTF-8 text. Keep each upload selection within 2,000 files and 1 MiB total. The editor accepts at most 500 test cases, limits each input and answer to 50,000 characters, and checks paths before saving. Review the preview, then choose **确认并追加** to add the paired cases to the problem draft. The cases are saved only when the problem form is submitted.

Only the site owner can read or write hidden test data. Public problem and submission APIs do not return hidden case contents.
