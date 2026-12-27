# TwoUsers

A Claude Code plugin that tests whether one user of your web app can view, change or delete another user's data.

It runs a copy of your app with fake users, tries every action as each of them and signed out, and then checks what really happened to the data.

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
```

Claude reads your code and works out how to start the app, how users sign in and which records belong to a user. It then shows you a table of who should be able to do what. Nothing runs until you agree to it.

You get a table, a sentence for each problem, and a `report.html` with the requests that prove it. Claude can then fix the problems and test again.

## Languages

It tests the running app through web requests, so the language does not matter. The tests in this repo use sample apps in JavaScript, Go, PHP, Java and Python. One of them uses pages, forms, cookies and CSRF tokens instead of a JSON API.

Claude also gets a list of addresses found in the code, so that forgotten ones are noticed. That list knows the common ways to write routes in JavaScript, TypeScript, Python, Go, Java, C#, PHP, Ruby and Rust. It is not complete.

## How it decides

- **It looks at the data, not the status code.** After each try, the owner opens the record again. An app that answers "403" but saves the change anyway is caught.
- **A refusal has to mean something.** It counts only if somebody who is allowed could do the same thing, and the other user was proven to be signed in. Otherwise the result is "can't check".
- **Errors are not refusals.** A crash or a rate limit gives "can't check".

## Safety

- It works on a copy without your `.env` files, keys and databases.
- It refuses addresses that are not on your computer, and code or settings that point at a remote database or contain a live key.
- The app does not get your environment variables, and it gets an empty home folder.
- It is not a sandbox. The app's code runs on your computer, and a program that ignores proxy settings can still reach the internet. Test only code you trust.

## Limits

- It tests only the actions in the plan. It does not prove that your app is secure.
- It needs a way to sign in test users. Apps that only allow "Sign in with Google" and similar cannot be tested unless they have a test setting.
- It does not test GraphQL subscriptions, WebSockets or multipart uploads.
- It does not look for other kinds of security problems.

[Schemathesis](https://github.com/schemathesis/schemathesis) also has an access check. It is a good choice if you have an OpenAPI or GraphQL schema and want many other API checks as well. TwoUsers needs no schema, and also tests changes and deletes.

## Without Claude

```
node bin/twousers.mjs prepare samples/php
cp samples/php/plan.json twousers-output/php/
node bin/twousers.mjs rules --run twousers-output/php
node bin/twousers.mjs confirm --run twousers-output/php
node bin/twousers.mjs access --run twousers-output/php --allow-code
```

Set `BUGS` to `"1"` under `env` in the plan to see the planted mistake. The last command ends with 0 if there are no problems, 2 if there are, and 1 if it could not run. [The plan format](skills/access/references/plan.md) is described separately.

Run the tests with `npm test`. Samples for languages you have not installed are skipped.

## License

MIT
