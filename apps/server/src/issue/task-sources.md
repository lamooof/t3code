# Task sources in Issues

Open **Settings → Issue trackers** for the environment running your checkout. Connect a source, then bind a T3 project to one or more of its offered scopes. Refresh **Issues** and select the source. Disconnect in the same settings to remove the saved connection and its bindings.

One T3 project has one standalone tracker binding alongside its Git host. To see all three sources together, bind separate T3 projects in the same environment and use the combined Issues view. Check that the environment is online before troubleshooting an empty list.

## ClickUp

1. Create a [personal API token](https://developer.clickup.com/docs/authentication). Use an account with access to the intended List.
2. Copy the List link and enter its numeric [List ID](https://developer.clickup.com/reference/gettasks) and token in ClickUp settings. Connect another account entry for another List.
3. Bind the offered List. The server reads home-list tasks including subtasks and closed tasks. A task shared from another home List is excluded.

The server uses the v2 List, Task and authorized-user endpoints. Generated links carry a list query parameter so T3 can resolve the binding. A bare ClickUp task URL lacks that context. Link from Issues instead.

## Linear

Connect the built-in Linear tracker with a personal API key and choose the team in project bindings. Existing Linear actions and permissions are unchanged.

## Airassvet Taskboard

1. Obtain an integration token with **taskboard:read** for the intended organization. If tool access is restricted, allow only the four tools below. A connection in a chat client does not automatically give T3 its token.
2. Enter the organization UUID and token in Airassvet settings. Use a separate connection per organization. The organization ID is sent on every request, including project discovery.
3. Bind a visible Taskboard project. Compare the project number, title and column of a known card with its original. Open it from Issues and verify that the original link selects the same card.

The server sends authenticated JSON POST requests to `https://airassvet.ru/api/mcp/call` with a tool name and input. Only the server reads the token. The read path uses these operations.

| Tool | Purpose |
| --- | --- |
| taskboard_project_list | Discover accessible project UUIDs and names using limit and offset |
| taskboard_workflow_context | Read the project key and map column IDs to names and completion flags |
| taskboard_task_list | Read a project page ordered by update or creation date, optionally restricted to assigned or created tasks |
| taskboard_task_get | Fetch a task by UUID and verify its project before returning details |

A task UUID identifies the card. The displayed project key and number can repeat across organizations. The column supplies the visible state. Completion uses systemStatus when present, falls back to status, and also recognizes done and cancelled columns. The text view flattens rich descriptions. Links use the Taskboard project route with taskId.

## Verification and limits

For each new source, search for a known title, change the open/closed filter, load the next page, open the original and link the card to a thread. Check that a second project with overlapping numbers opens the right card. Verify that disconnecting one account leaves other sources usable.

Both new adapters are read-only. They omit discussions, mention filtering, attachments and edits. Search filters up to five provider pages per request. Continue loading for further matches. HTTP 401 indicates a rejected credential, 403 suggests checking permissions, 404 can mean the task moved outside the bound scope, and 429 indicates throttling. Never paste a token into an issue or log.
