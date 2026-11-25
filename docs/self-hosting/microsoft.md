# Microsoft 365 setup

{{ app }} signs in through an **app registration in your company's Entra ID**, open only to your own tenant. It uses delegated permissions: it acts as each person who signs in, with their own calendar and mailbox, and never gets access to the whole organization. Member accounts of your tenant can sign in; guest accounts can't.

You need a **Global Administrator** or **Application Administrator** for the Entra steps, and the one-time setup link from the [install](install.md#5-run-the-setup-wizard). Everyone who uses {{ app }} needs an Exchange Online mailbox, that is a Microsoft 365 licence that includes Exchange.

Open the setup link and choose **Microsoft 365** under *Where are your company's email and calendars?*. The wizard shows the same steps as below, with the values to copy for your site.

## 1. Register the app

1. Open the [Entra admin center → App registrations](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade), signed in with your work account, and choose **New registration**.
2. Name it, for example *{{ app }}*. This is what people see when they sign in.
3. **Supported account types: Accounts in this organizational directory only.**
4. **Redirect URI**: choose **Web** and enter `https://<site domain>/api/auth/callback`, for example `https://meet.example.com/api/auth/callback`. The wizard shows the exact address.

<!-- screenshot to add: ../assets/screens/console/ms-register.png (Register an application form: name, "this organizational directory only", Web redirect URI filled in) -->


For more [sites](brands.md), add each site's address under **Authentication → Web → Redirect URIs** later:

```text
https://meet.example.com/api/auth/callback
https://meet.other-brand.example/api/auth/callback
```

## 2. Add the permissions

Under **API permissions → Add a permission → Microsoft Graph → Delegated permissions**, add:

| Permission | Used for |
|---|---|
| `openid`, `email`, `profile` | Sign-in. |
| `offline_access` | Keeping access while you're offline, so clients can book you and changes made in Outlook are picked up. |
| `User.Read` | Name, email address and photo, and checking that the account isn't a guest. |
| `Calendars.ReadWrite` | Creating, changing and cancelling the events {{ app }} makes, with their Teams links, and reading busy times for booking pages. |
| `Mail.Send` | Sending {{ app }}'s branded emails. Send only: {{ app }} can't read mail. |

<!-- screenshot to add: ../assets/screens/console/ms-permissions.png (API permissions list with all 7 delegated permissions, "Granted for <company>" ticks after consent) -->


Then choose **Grant admin consent for** *your company*, so nobody is asked one by one.

## 3. Create a client secret

Under **Certificates & secrets → Client secrets**, choose **New client secret**. Its **Value** is shown **only once**, so keep the page open and go straight to the next step.

<!-- screenshot to add: ../assets/screens/console/ms-secret.png (Certificates & secrets right after creating one: Value and Expires columns highlighted, Value blurred) -->


Note the date in the **Expires** column too. Entra secrets last at most 2 years; {{ app }} reminds admins before it runs out (see [renewing the secret](#renewing-the-secret)).

## 4. Paste the details into the wizard

In this order:

![The setup wizard, Microsoft 365](../assets/screens/setup-microsoft.png)

1. **Client secret value**: the secret's *Value*, while it's still on screen. Not the *Secret ID* next to it; the wizard tells you if you paste that by mistake.
2. **Secret expires**: the date from the *Expires* column.
3. **Directory (tenant) ID** and **Application (client) ID**: both on the app's **Overview** page.

<!-- screenshot to add: ../assets/screens/console/ms-overview.png (app Overview: the two IDs highlighted and blurred) -->


The secret is stored encrypted in the database. Nobody can read it back, not even admins.

!!! warning "Keep the secret out of files and repositories"
    Copy the value straight into the wizard. Use a separate app registration for production and for development, so a leaked development secret can't be used against production.

## 5. Test sign-in

Choose **Test sign-in with Microsoft** and sign in with your work account. Nothing is saved until this passes. It checks that:

- the account belongs to the tenant whose ID you entered, and isn't a guest;
- every permission above was granted;
- {{ app }} can read your calendar, which needs an Exchange Online mailbox.

If something is wrong, the wizard says what in plain words; see also [Troubleshooting](troubleshooting.md#microsoft-365-sign-in). When it passes, you're the first admin and the wizard moves on to your site's name and colour.

## Who may sign in

Every **member** account of your tenant can sign in, whatever its email domain. Guest accounts and personal Microsoft accounts can't. `ALLOWED_DOMAIN` isn't used on Microsoft 365; the tenant decides. To keep someone out, [remove them](operations.md#removing-someone) or block their account in Entra.

## Sender addresses for extra brands

If a [site](brands.md) should send its emails from another domain (for example `you@other-brand.example` instead of `you@example.com`):

1. Add that domain to Microsoft 365 as an accepted domain.
2. Give each person who uses the site an address on it as an alias of their mailbox.
3. Turn on sending from aliases for the organization, in Exchange Online PowerShell: `Set-OrganizationConfig -SendFromAliasEnabled $true`.
4. Set the site's sender domain under **Profile → Brands**.

This applies to {{ app }}'s own branded emails. Exchange's calendar invitations always come from the person's main address.

When Exchange refuses to send from an alias, {{ app }} sends the email from the person's own address instead, so sending never fails, and admins see a warning at the top of the meeting list until an email from that domain goes out from the alias.

## Renewing the secret

The client secret expires. Admins see a banner on the meeting list from **30 days** before, and a line in their [daily email](../guide/profile.md#time-and-email) 30 and 7 days before, if they get it.

1. In Entra, open the app's **Certificates & secrets** and create a new client secret.
2. In {{ app }}, open **Profile → Team access → Microsoft connection**.
3. Under **Renew the secret**, enter the new **Value** and its **Expires** date, with the same tenant and application IDs, and choose **Test sign-in and save**.
4. Delete the old secret in Entra.

Nothing changes until the test sign-in passes, and nobody else has to sign in again.

!!! danger "Renew it before it expires"
    Once the secret has expired, nobody can sign in, meetings can't be created or changed, booking pages show no times and sync stops. Only an admin who is still signed in can renew it then. Everyone's banner clears at the next sync, within about 10 minutes of renewing.

A new app registration (a new *Application (client) ID*) works the same way, but signs everyone else out of Microsoft: they see **Sign in again** at the top of the page. It must be in the same tenant.

## Removing access

- **One person**: remove them in [Profile → Team access](operations.md#removing-someone). To end their access at Microsoft too, use **Revoke sessions** on their user in Entra, or block their sign-in.
- **Everyone**: delete the app registration in Entra. Every stored token stops working at once.
