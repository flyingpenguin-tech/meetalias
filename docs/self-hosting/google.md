# Google Workspace setup

{{ app }} is a Google OAuth app **internal to your Workspace**. Internal apps need no review by Google, even for Calendar and Gmail access, and only accounts in your Workspace can use them.

You need a Workspace admin for steps 2 and 5, and a Google Cloud project in the same organization. On Microsoft 365, see [Microsoft 365 setup](microsoft.md) instead.

## 1. Create a project and enable the APIs

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project, for example *{{ app }}*. Pick your Workspace organization as its location.
2. Under **APIs & Services → Library**, enable:
    - **Google Calendar API**
    - **Gmail API**

<!-- screenshot to add: ../assets/screens/console/google-apis.png (API Library: Google Calendar API and Gmail API, both "Enabled") -->


## 2. Configure the consent screen

Under **APIs & Services → OAuth consent screen** (called **Google Auth Platform → Branding / Audience** in newer consoles):

- **User type: Internal.** This is what limits sign-in to your Workspace and skips Google's verification.

<!-- screenshot to add: ../assets/screens/console/google-audience.png (consent screen / Audience: User type Internal selected) -->

- App name, support email and logo: what people see when they first sign in.
- **Scopes**: add

    | Scope | Used for |
    |---|---|
    | `openid`, `email`, `profile` | Sign-in, name and photo. |
    | `https://www.googleapis.com/auth/calendar.events` | Creating, changing and reading back the events {{ app }} makes. |
    | `https://www.googleapis.com/auth/calendar.freebusy` | Busy times for booking pages. Only times, never event details. |
    | `https://www.googleapis.com/auth/gmail.send` | Sending invites. Send only: {{ app }} can't read mail. |

<!-- screenshot to add: ../assets/screens/console/google-scopes.png (Data access / scopes: the 6 scopes added) -->


## 3. Create the OAuth client

Under **APIs & Services → Credentials**, choose **Create credentials → OAuth client ID**:

- **Application type**: Web application.
- **Authorized redirect URIs**: one per site, `https://<site domain>/api/auth/callback`:

    ```text
    https://meet.example.com/api/auth/callback
    https://meet.other-brand.example/api/auth/callback
    ```

<!-- screenshot to add: ../assets/screens/console/google-client.png (Create OAuth client ID: Web application, redirect URI filled in) -->


Paste the **client ID** and **client secret** into the [setup wizard](install.md#5-run-the-setup-wizard) and choose **Test sign-in with Google**.

<!-- screenshot to add: ../assets/screens/console/google-client-secret.png (the "OAuth client created" dialog with client ID and secret blurred) -->


!!! warning "Keep the secret out of files and repositories"
    Don't download the client JSON file into the project directory; copy the two values straight into the wizard. Use a separate OAuth client for production and for development, so a leaked development secret can't be used against production.

## 4. Decide who may sign in

The wizard's test sign-in sets the allowed domain to your account's Workspace domain (for example `example.com`) and makes you the first admin. Only verified accounts **of that domain** can sign in, even though the OAuth app is already internal. See [Configuration](configuration.md#environment-variables).

## 5. Optional: sender aliases for extra brands

If a [site](brands.md) should send invites from another domain (for example `you@other-brand.example` instead of `you@example.com`):

1. Add that domain to Workspace (as a secondary domain or a domain alias).
2. Give each person who uses the site an address on it and add it in **Gmail → Settings → Accounts → Send mail as**.
3. Set the site's **Invite sender domain** on the **Brands** page (**Edit**).

When someone has no such alias, Gmail sends from their primary address instead, so sending never fails.
