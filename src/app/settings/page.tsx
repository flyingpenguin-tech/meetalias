import { requireUser } from '@/lib/session'
import { getSettings } from '@/lib/settings'
import { formatRanges } from '@/lib/slots'
import { baseUrl as brandUrl } from '@/lib/brand'
import { deleteTypeAction, saveHoursAction, savePageAction, saveTypeAction } from './actions'
import { HoursForm, PageForm, TypeForm, TypeToggle } from './SettingsForms'
import { AddPanel, ListRow } from '../ui'
import { CopyLink } from '../CopyLink'
import { provider } from '@/lib/provider'
import Link from 'next/link'

/** "30 min · 4 h notice" */
function typeMeta(t: { durationMin: number; bufferMin: number; minNoticeMin: number }) {
  const n = t.minNoticeMin
  const notice = !n ? 'no notice needed' : n % 1440 === 0 ? `${n / 1440} d notice` : `${+(n / 60).toFixed(1)} h notice`
  return [`${t.durationMin} min`, t.bufferMin && `${t.bufferMin} min buffer`, notice].filter(Boolean).join(' · ')
}

export default async function Settings() {
  const user = await requireUser()
  const s = await getSettings(user.id, user.brand)
  const baseUrl = brandUrl(user.brand)
  const pageNames = s.pages.map((p) => p.handle)
  const pageOf = (id: number | null) => s.pages.find((p) => p.id === id)?.handle
  const groups = [
    ...s.pages.map((p) => ({ handle: p.handle as string | null, types: s.types.filter((t) => t.pageId === p.id) })),
    { handle: null, types: s.types.filter((t) => !pageOf(t.pageId)) },
  ].filter((g) => g.types.length)
  const hours = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [`day${d}`, formatRanges(s.hours.filter((h) => h.weekday === d))]))
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Booking settings</h1>
          <p className="muted">How clients book time with you on this site. Your photo, name and timezone are in <Link href="/profile">Profile</Link>.</p>
        </div>
      </div>
      <section className="set">
        <div className="set-intro"><h2>Booking page</h2><p className="muted">The link you share. Its title and intro are the first thing clients read.</p></div>
        {s.pages.length > 0 ? (
          <ul className="list" aria-label="Your booking pages">
            {s.pages.map((p) => (
              <ListRow key={p.id} label={`page ${p.handle}`} title={p.title || 'Book a meeting'} meta={<a href={`/${p.handle}`} target="_blank" rel="noreferrer">{baseUrl}/{p.handle} ↗</a>}
                actions={<CopyLink url={`${baseUrl}/${p.handle}`} />}>
                <PageForm action={savePageAction.bind(null, p.id)} initial={{ title: p.title, intro: p.intro }} />
              </ListRow>
            ))}
          </ul>
        ) : (
          <p className="list-empty muted">Add a meeting type below; its booking page is created with it.</p>
        )}
      </section>
      <section className="set">
        <div className="set-intro"><h2>Weekly hours</h2><p className="muted">When you can be booked. Busy times in your {provider.words.calendar} are always left out.</p></div>
        <HoursForm action={saveHoursAction} initial={hours} />
      </section>
      <section className="set">
        <div className="set-intro"><h2>Meeting types</h2><p className="muted">What clients can book. Each type sits on a booking page; types sharing a page are listed together at its link.</p></div>
        <div className="list-section">
          {groups.map((g) => (
            <div key={g.handle ?? ''} className="list-group">
              {g.handle && s.pages.length > 1 && <span className="eyebrow">/{g.handle}</span>}
              <ul className="list">
                {g.types.map((t) => {
                  const values = {
                    page: pageOf(t.pageId) ?? '', name: t.name, slug: t.slug, durationMin: String(t.durationMin), bufferMin: String(t.bufferMin),
                    minNoticeHours: String(t.minNoticeMin / 60), horizonDays: String(t.horizonDays), active: t.active ? 'on' : '',
                  }
                  const url = g.handle ? `${baseUrl}/${g.handle}/${t.slug}` : null
                  return (
                    <ListRow key={t.id} label={t.name} className={`type-row${t.active ? '' : ' paused'}`} title={t.name}
                      meta={<>{typeMeta(t)}{g.handle && <> · /{g.handle}/{t.slug}</>}</>}
                      actions={<><TypeToggle name={t.name} action={saveTypeAction.bind(null, t.id)} values={values} />{url && <CopyLink url={url} />}</>}>
                      <TypeForm key={String(t.active)} action={saveTypeAction.bind(null, t.id)} isNew={false} baseUrl={baseUrl} pages={pageNames} initial={values} onDelete={deleteTypeAction.bind(null, t.id)} />
                    </ListRow>
                  )
                })}
              </ul>
            </div>
          ))}
          <AddPanel label="New meeting type" title="New meeting type">
            <TypeForm action={saveTypeAction.bind(null, null)} isNew baseUrl={baseUrl} pages={pageNames} initial={{ page: pageNames[0] ?? '' }} />
          </AddPanel>
        </div>
      </section>
    </>
  )
}
