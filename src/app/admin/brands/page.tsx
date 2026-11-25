import { headers } from 'next/headers'
import { promises as dns } from 'node:dns'
import { requireAdmin } from '@/lib/session'
import { assetUrl, type Brand } from '@/lib/brand'
import { brandList } from '@/lib/brands-config'
import { pendingBrands } from '@/lib/brands-db'
import { count, planLimit } from '@/lib/plan'
import { LIMITS } from '@/lib/limits'
import { addBrandAction, archiveBrandAction, brandLogoAction, deleteBrandAction, saveBrandAction, verifyBrandAction } from '../actions'
import { BrandForm, LogoForm, NewBrandForm, VerifyForm } from './BrandForms'
import { provider } from '@/lib/provider'
import { AddPanel, ListRow } from '../../ui'
import { CopyLink } from '../../CopyLink'

const STATUS = { dns: 'Waiting for DNS', https: 'Getting HTTPS certificate' }

function Swatch({ b }: { b: Brand }) {
  return (
    <span className="brand-swatch" style={{ background: b.logo ? '#fff' : b.color }} aria-hidden="true">
      {b.logo ? <img src={assetUrl(b.logo.file)} alt="" /> : b.name.charAt(0).toUpperCase()}
    </span>
  )
}

function Edit({ b }: { b: Brand }) {
  return (
    <>
      {/* the logo first: it uploads on its own, and Save brand closes the panel, so it comes last */}
      <LogoForm key={b.logo?.file ?? 'none'} action={brandLogoAction.bind(null, b.key)} name={b.name} maxKb={LIMITS.MAX_IMAGE_KB}
        logo={b.logo && { url: assetUrl(b.logo.file), wordmark: b.logo.wordmark }} />
      <hr className="divider" />
      <BrandForm action={saveBrandAction.bind(null, b.key)} mail={provider.words.mail}
        initial={{ name: b.name, color: b.color, senderDomain: b.senderDomain ?? '', noReply: b.noReply ?? '', owner: b.owner ?? '' }} />
    </>
  )
}

export default async function Brands() {
  await requireAdmin()
  const brands = brandList()
  const pending = await pendingBrands()
  const active = brands.filter((b) => !b.archived).length
  const max = planLimit('MAX_BRANDS')
  const h = await headers()
  const self = (h.get('x-forwarded-host') ?? h.get('host') ?? '').replace(/:\d+$/, '')
  const ips = pending.length ? await dns.lookup(self, { all: true }).then((a) => a.map((x) => x.address), () => []) : []
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Brands</h1>
          <p className="muted">Each brand is a site on its own domain, with its own name, colours and logo.</p>
        </div>
      </div>
      <div className="list-section">
      <ul className="list" aria-label="Brands">
        {brands.map((b) => (
          <ListRow key={b.key} label={b.name} className={b.archived ? 'removed' : ''} leading={<Swatch b={b} />}
            title={<>{b.name} {b.archived && <span className="badge">archived</span>}</>}
            meta={<a href={b.url} target="_blank" rel="noreferrer">{b.url.replace(/^https?:\/\//, '')} ↗</a>}
            actions={(b.archived || active > 1) && (
              <form action={archiveBrandAction.bind(null, b.key, !b.archived)}>
                <button type="submit" className="secondary" aria-label={`${b.archived ? 'Restore' : 'Archive'} ${b.name}`}
                  title={b.archived ? undefined : 'No new meetings or bookings; existing links keep working'}>
                  {b.archived ? 'Restore' : 'Archive'}
                </button>
              </form>
            )}>
            <div className="stack"><Edit b={b} /></div>
          </ListRow>
        ))}
        {pending.map((b) => (
          <ListRow key={b.key} label={b.name} leading={<Swatch b={b} />} defaultOpen editLabel="Set up"
            title={<>{b.name} <span className="badge">{STATUS[b.status]}</span></>}
            meta={b.host}
            actions={
              <form action={deleteBrandAction.bind(null, b.key)}>
                <button type="submit" className="secondary" aria-label={`Delete ${b.name}`}>Delete</button>
              </form>
            }>
            <div className="stack">
              {b.status === 'dns' ? (
                <>
                  <p>At your DNS provider, create these two records, then press <b>Verify</b>:</p>
                  <div className="table-wrap">
                    <table className="dns-records">
                      <thead><tr><th>Type</th><th>Name</th><th>Value</th></tr></thead>
                      <tbody>
                        <tr><td>CNAME</td><td><code>{b.host}</code></td><td><code>{self}</code></td></tr>
                        <tr><td>TXT</td><td><code>_meetings.{b.host}</code></td><td><code>{b.dnsToken}</code></td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p className="muted">
                    A bare domain (like example.com) can&apos;t have a CNAME: use A/AAAA records{ips.length ? <> to <code>{ips.join(', ')}</code></> : ' to this server’s addresses'} instead.
                    The TXT record proves the domain is yours.
                  </p>
                </>
              ) : (
                <p>DNS is verified. The HTTPS certificate is on its way; this takes up to 5 minutes. Press <b>Verify</b> to check.</p>
              )}
              <p className="muted">
                Also add <code>{b.url}/api/auth/callback</code> <CopyLink url={`${b.url}/api/auth/callback`} label="Copy" /> to
                the authorized redirect URIs of your {provider.words.name} OAuth client, or nobody can sign in on the new domain.
              </p>
              <VerifyForm action={verifyBrandAction.bind(null, b.key)} label={b.name} />
              <hr className="divider" />
              <Edit b={b} />
            </div>
          </ListRow>
        ))}
      </ul>
      {max && brands.length + pending.length >= max ? (
        <p className="muted">Your plan includes {count(max, 'brand')}. Contact us to add more.</p>
      ) : (
        <AddPanel label="New brand" title="New brand">
          <NewBrandForm action={addBrandAction} />
        </AddPanel>
      )}
      </div>
    </>
  )
}
