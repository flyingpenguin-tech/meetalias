import { isAdminEmail, requireUser, seats } from '@/lib/session'
import { ConfirmButton } from '../ConfirmButton'
import { getProfile } from '@/lib/settings'
import { photoUrl } from '@/lib/photo'
import { sql } from '@/lib/db'
import { photoAction, removeUserAction, restoreUserAction, saveDetailsAction, saveProfileAction, setAdminAction, signOutUserAction } from './actions'
import { DetailsForm, ProfileForm } from '../settings/SettingsForms'
import { PhotoForm } from '../settings/PhotoForm'
import { ListRow } from '../ui'
import { Avatar } from '../Avatar'
import { provider } from '@/lib/provider'
import Link from 'next/link'

export default async function Profile() {
  const user = await requireUser()
  const p = await getProfile(user.id)
  const team = user.isAdmin
    ? await sql<{ id: number; email: string; name: string; photoVersion: number | null; removed: boolean; isAdmin: boolean }[]>`
        SELECT id, email, name, CASE WHEN photo IS NOT NULL AND removed_at IS NULL THEN photo_version END AS photo_version, removed_at IS NOT NULL AS removed, is_admin
        FROM users ORDER BY removed_at IS NOT NULL, name, email`
    : []
  const seat = user.isAdmin ? await seats() : null
  const dbAdmins = team.filter((t) => t.isAdmin && !t.removed).length
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Profile</h1>
          <p className="muted">{user.email} · the same on every site</p>
        </div>
      </div>
      <section className="set">
        <div className="set-intro"><h2>About you</h2><p className="muted">What clients see on your booking pages and in invites.</p></div>
        <div className="card stack">
          <PhotoForm action={photoAction} name={p.name || user.email} photo={user.photo ?? null} hasGooglePhoto={!!user.hasGooglePhoto} providerName={provider.words.name} />
          <hr className="divider" />
          <DetailsForm action={saveDetailsAction} initial={{ name: p.name, headline: p.headline }} />
        </div>
      </section>
      <section className="set">
        <div className="set-intro"><h2>Time and email</h2><p className="muted">Your timezone, and a morning email with your day.</p></div>
        <ProfileForm action={saveProfileAction} initial={{ timezone: p.timezone, digest: p.digest ? 'on' : '', digestAt: p.digestAt }} timezones={Intl.supportedValuesOf('timeZone')} />
      </section>
      {user.isAdmin && (
        <section className="set" id="team">
          <div className="set-intro">
            <h2>Team access</h2>
            <p className="muted">Admins manage the team and the site's settings. Sign someone out on every device, e.g. when they lose a laptop. Remove people who leave: they can't sign in, their booking pages close, and their meetings stay.</p>
            <p><Link href="/admin/brands">Brands</Link>: names, colours and logos of your sites. <Link href="/admin/google">{provider.words.name} connection</Link>: the sign-in credentials.</p>
            {seat?.max && <p className={seat.used > seat.max ? 'error' : 'muted'}>{seat.used} of {seat.max} people on your plan.</p>}
          </div>
          <ul className="list" aria-label="Team">
            {team.map((t) => (
              <ListRow key={t.id} leading={<Avatar name={t.name || t.email} src={photoUrl(t.id, t.photoVersion)} size={36} />} title={t.name || t.email.split('@')[0]} meta={t.email}
                className={t.removed ? 'removed' : undefined}
                actions={
                  t.removed ? (
                    <form action={restoreUserAction.bind(null, t.id)}>
                      <span className="badge">Removed</span> <button type="submit" className="secondary">Restore</button>
                    </form>
                  ) : (
                    <>
                      {isAdminEmail(t.email) ? (
                        <span className="badge" title="Set in ADMIN_EMAILS on the server">Admin (server)</span>
                      ) : t.isAdmin ? (
                        <form action={setAdminAction.bind(null, t.id, false)}>
                          <span className="badge">Admin</span>{' '}
                          {/* the last admin can't step down; the server refuses it too */}
                          {dbAdmins > 1 && <button type="submit" className="secondary" aria-label={`Remove admin from ${t.email}`}>Remove admin</button>}
                        </form>
                      ) : (
                        <form action={setAdminAction.bind(null, t.id, true)}>
                          <button type="submit" className="secondary" aria-label={`Make ${t.email} admin`}>Make admin</button>
                        </form>
                      )}
                      <form action={signOutUserAction.bind(null, t.id)}>
                        <button type="submit" className="secondary">Sign out everywhere</button>
                      </form>
                      {t.id !== user.id && (
                        <form action={removeUserAction.bind(null, t.id)}>
                          <ConfirmButton className="danger" confirm="Remove" message={`Remove ${t.email}? They are signed out, can't sign in again, and their booking pages close. You can restore them later.`}>Remove</ConfirmButton>
                        </form>
                      )}
                    </>
                  )
                } />
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
