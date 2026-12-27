# plan.json

```json
{
  "app": {
    "setup": ["npm ci", "npm run migrate"],
    "start": "node server.js",
    "url": "http://localhost:4801",
    "ready": "/health",
    "env": { "PORT": "4801", "DATABASE_URL": "file:./test.sqlite" }
  },
  "users": {
    "alice": {
      "signIn": [
        { "method": "POST", "path": "/signup", "json": { "email": "alice-{{unique}}@test.example", "password": "Test-{{unique}}" } },
        { "method": "POST", "path": "/login", "json": { "email": "alice-{{unique}}@test.example", "password": "Test-{{unique}}" }, "save": { "token": "data.token" } }
      ],
      "headers": { "Authorization": "Bearer {{token}}" },
      "check": { "path": "/me", "contains": "{{unique}}" }
    },
    "bob": { "...": "the same steps with another e-mail" }
  },
  "resources": [
    {
      "name": "order",
      "owner": "alice",
      "create": { "method": "POST", "path": "/orders", "json": { "note": "{{marker}}" }, "save": { "id": "order.id" } },
      "read": { "path": "/orders/{{id}}" },
      "actions": [
        { "name": "list", "path": "/orders", "allow": ["alice"] },
        { "name": "view", "path": "/orders/{{id}}", "allow": ["alice"] },
        { "name": "change", "method": "PATCH", "path": "/orders/{{id}}", "json": { "note": "{{new}}" }, "allow": ["alice"] },
        { "name": "cancel", "effect": "change", "method": "POST", "path": "/orders/{{id}}/cancel", "allow": ["alice"] },
        { "name": "delete", "method": "DELETE", "path": "/orders/{{id}}", "allow": ["alice"] }
      ]
    }
  ],
  "notTested": [{ "method": "POST", "path": "/orders/{id}/pay", "reason": "needs the payment company" }]
}
```

## app

- `setup`: commands that run first, in the copy. They get your normal home folder, but not your environment variables.
- `start`: the command that starts the app and keeps running. `stop`: only needed if the app leaves something running, such as `docker compose down`.
- `cwd`: a folder inside the app, for projects with several parts.
- `url`: must be on this computer. Use a free port.
- `ready`: any address that answers once the app is up.
- `env`: every setting the app needs, with test values. The app gets nothing from your own environment and an empty home folder.
- `waitSeconds`: how long to wait for the start (60). `settleMs`: wait after each change, for apps that save in the background.

## users

At least two. The first is the default owner. Add an `admin` if the app has one. "signed out" is always tested as well, so do not add it.

- `signIn`: steps in order. Cookies are kept for each user.
- `headers`: sent with every request after signing in. Not needed for cookies.
- `check`: a page that shows something only this user sees, which proves that they are signed in. Without it, TwoUsers tries to create and read a record as that user.

## Requests

- `method` (default GET), `path`, `headers`, and `json` or `form`.
- `save`: values to keep from the answer. `"token": "data.token"` reads JSON. `{"match": "name=\"csrf\" value=\"([^\"]+)\""}` reads the first group of a pattern from the page. `{"in": "headers", "match": "location: /orders/(\\d+)"}` reads it from the headers.

Values:
- `{{unique}}`: different for each user and each sign-in.
- `{{marker}}`: text that identifies this test record. Put it in a field that the read request shows.
- `{{new}}`: the changed text. Put it in every change request that has a text field.
- `{{my_NAME}}`: the value saved by whoever sends the request. Use it when the record has a value with the same name, such as `{{my_token}}` in the body for an account.
- Everything named in `save`.

## resources

- `create`: makes a fresh record for every single try, signed in as the owner.
- `read`: how the owner sees the record. TwoUsers uses it to find out what really happened, whatever status code the app gave. It must show `{{marker}}`. Set `reader` if somebody else has to look, such as an admin.
- `freshOwner: true`: for the user's own account. A new owner signs up for every try. `create` is not needed. `read` must show the owner's `{{unique}}`, for example as part of the e-mail address.

## actions

- `allow`: who may do it. Use user names or `"signed out"`.
- `effect`: `read`, `change` or `delete`. It follows from the method, so set it when a POST deletes something.
- `before`: steps the same person does first, such as opening the page with the CSRF value.
- For files, put `{{marker}}` in the content of a text file. Uploads that need multipart forms are not supported, so create the file through `setup` or list them in `notTested`.
