# Studio API

What an app calls to use the DAW agent. `studio/api.js` does all of this in JavaScript.

Sign people in with Supabase Auth. Send these headers with every call:

```
Authorization: Bearer <the person's access token>
apikey: <the anon key>
```

## Upload

1. `POST {SUPABASE_URL}/storage/v1/object/daw-projects/{user id}/{any unique name}` with the file as the body (10 MB at most).
2. Call `create` with the path `{user id}/{that name}`. A file that can't be edited is refused and deleted.

## The function

`POST {SUPABASE_URL}/functions/v1/daw` with a JSON body:

| Body | Answer |
|---|---|
| `{"action":"create","name":"Song","path":"…"}` | `{project, summary}` |
| `{"action":"open","id":"…"}` | `{project, summary}` |
| `{"action":"call","id":"…","tool":"add_effect","input":{"track":"2","effect":"reverb","mix":25}}` | `{project, summary, result}` |
| `{"action":"undo","id":"…"}` | `{project, summary}` |
| `{"action":"chat","id":"…","message":"add reverb to the vocals"}` | A stream, below |

- `project`: `id`, `name`, `format`, `rev`, `versions` (oldest first; the last is the current file), `chat`, `updated_at`.
- `summary`: `daw`, `tempo`, `can_add`, and `tracks` with volume, pan, mute, effects and sends. A `volume_db` or send `db` of `null` is silent.
- Tools and their inputs are `TOOLS` in `supabase/functions/daw/core/daw.js`.
- Errors are a 4xx or 5xx with `{"error": "…"}`, worded to be shown to the person.

`chat` answers with one JSON object a line:

```
{"type":"edit","text":"Added Reverb as effect 1 at 25% mix, …"}
{"type":"done","project":{…},"summary":{…},"reply":"I added …"}
```

or it ends with `{"type":"error","error":"…"}`, and then nothing was saved. If the connection
drops, the turn usually still finishes: call `open` to see.

## List, download, delete

- List: `GET {SUPABASE_URL}/rest/v1/daw_projects?select=id,name,format,updated_at&order=updated_at.desc`
- Download: `GET {SUPABASE_URL}/storage/v1/object/authenticated/daw-projects/{path}`, with the last version's `path`
- Delete: `DELETE {SUPABASE_URL}/rest/v1/daw_projects?id=eq.{id}`, then delete each version's file from storage
