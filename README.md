# TwoUsers

A Claude Code plugin with two tests for web apps in any language:

- `/twousers:access`: can one user view, change or delete another user's data?
- `/twousers:forget`: what is left after a user deletes their account?

Both run a copy of your app with fake users and check what really happened to the data.

## Access test

It tries every action as each user and signed out.

```
                                    alice  bob            admin          signed out
list note (GET /notes)              yes    not shown      not shown      refused
view note (GET /notes/{{id}})       yes    refused        yes            refused
change note (PUT /notes/{{id}})     yes    YES (problem)  YES (problem)  refused
delete note (DELETE /notes/{{id}})  yes    refused        yes            refused

Problems:
- bob can change a note that belongs to alice (change: PUT /notes/{{id}}), even though
  the app answered 403 as if it had refused.
```

This is the result for the PHP sample app in this repo, which has that mistake planted in it.

## Deletion test

It fills the app with one person's data, deletes the account, and searches everywhere the app stores something. A second person stays, to notice when too much is deleted.

```
STILL THERE      old session              alice is still signed in after the deletion
STILL THERE      search.log               the file with their text
STILL THERE      shop.sqlite: newsletter  1 row with a sha256 fingerprint of alice-...@test.example (in hash)
STILL THERE      uploads/2.bin            the file with their text
look             shop.sqlite: stats       1 row added for this person is still there, without their text
kept on purpose  shop.sqlite: invoices    1 row with their text (in name). Kept because: the tax office wants invoices for years
gone             shop.sqlite: users       nothing left
```

This is part of the result for the sample shop in this repo, with planted mistakes.

It looks in:
- SQLite, PostgreSQL, MySQL and MariaDB,
- files the app writes, such as uploads, logs and temporary files,
- the app's own output,
- anything else that a command on your computer can print, such as Redis.

## Install

You need Claude Code and Node 20 or newer.

```
/plugin marketplace add priyanxhu-2061/TwoUsers
/plugin install twousers@twousers
```

## Use

```
/twousers:access
/twousers:access path/to/app
/twousers:access https://github.com/you/your-app
/twousers:forget
```

Claude reads your code and works out how to start the app, how users sign in and which records belong to a user. It then shows you what it will test and which commands it will run. Nothing runs until you agree to it.

You get a table, a sentence for each problem, and a web page with the proof. Claude can then fix the problems and test again.

## Languages

It tests the running app through web requests, so the language does not matter. The access tests in this repo use sample apps in JavaScript, Go, PHP, Java and Python. One of them uses pages, forms, cookies and CSRF tokens instead of a JSON API.

Claude also gets a list of addresses found in the code, so that forgotten ones are noticed. That list knows the common ways to write routes in JavaScript, TypeScript, Python, Go, Java, C#, PHP, Ruby and Rust. It is not complete.

## How it decides

- **It looks at the data, not the status code.** After each try, the owner opens the record again. An app that answers "403" but saves the change anyway is caught.
- **A refusal has to mean something.** It counts only if somebody who is allowed could do the same thing, and the other user was proven to be signed in. Otherwise the result is "can't check".
- **Errors are not refusals.** A crash or a rate limit gives "can't check".
- **"Gone" means it was there before.** A place that never held data of the test person is listed as not tested.

## Safety

- It works on a copy without your `.env` files, keys and databases.
- It refuses addresses that are not on your computer, and code or settings that point at a remote database or contain a live key.
- The app does not get your environment variables, and it gets an empty home folder.
- It is not a sandbox. The app's code runs on your computer, and a program that ignores proxy settings can still reach the internet. Test only code you trust.

## Limits

- It tests only the actions in the plan. It does not prove that your app is secure.
- It needs a way to sign in test users. Apps that only allow "Sign in with Google" and similar cannot be tested unless they have a test setting.
- It does not test GraphQL subscriptions or WebSockets.
- The deletion test cannot see backups, or data that other companies hold.
- It searches files for the person's text. A log line with only their user number is not noticed. Databases can also keep deleted rows in unused space for a while, which is not checked.
- It does not tell you whether you follow a privacy law such as the GDPR. Some data may have to be kept.
- It does not look for other kinds of security problems.

[Schemathesis](https://github.com/schemathesis/schemathesis) also has an access check. It is a good choice if you have an OpenAPI or GraphQL schema and want many other API checks as well. TwoUsers needs no schema, and also tests changes, deletes and what is left after an account is deleted.

## Without Claude

```
node bin/twousers.mjs prepare samples/php
cp samples/php/plan.json twousers-output/php/
node bin/twousers.mjs rules --run twousers-output/php
node bin/twousers.mjs confirm --run twousers-output/php
node bin/twousers.mjs access --run twousers-output/php --allow-code
```

For the deletion test, use `samples/forget` and `forget` in place of `samples/php` and `access`.

Set `BUGS` to `"1"` under `env` in the plan to see the planted mistake. The last command ends with 0 if there are no problems, 2 if there are, and 1 if it could not run. [The plan format](skills/access/references/plan.md) is described separately.

Run the tests with `npm test`. Samples for languages you have not installed are skipped.

## License

MIT
