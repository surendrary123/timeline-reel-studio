import { useState } from 'react';
import { ShieldCheck, Smartphone, X, CheckCircle2, Lock, Network } from 'lucide-react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
}

export function PrivacyModal({ open, onClose }: ModalProps) {
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ShieldCheck size={20} color="#4ade80" />
            <h2 className="modal-title">Zero-Upload Privacy Architecture</h2>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="privacy-badge-box">
          <Lock size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>Your Timeline.json never leaves your device.</strong> All JSON parsing,
            privacy masking, map compositing, WebCodecs MP4 encoding, GIF generation, and poster
            rendering happen 100% locally in your browser&apos;s RAM.
          </div>
        </div>

        <div className="modal-step">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
            <Network size={14} color="#38bdf8" />
            <strong>How to verify zero uploads yourself (10 seconds):</strong>
          </div>
          <ol style={{ margin: 0, paddingLeft: 18 }}>
            <li>
              Open browser DevTools (<code>F12</code> or <code>Cmd+Opt+I</code>).
            </li>
            <li>
              Select the <strong>Network</strong> tab and click the <strong>Fetch/XHR</strong>{' '}
              filter.
            </li>
            <li>
              Drop your <code>Timeline.json</code> file into the studio.
            </li>
            <li>
              Confirm there are <strong>zero POST/PUT requests</strong> — the only outbound
              requests are read-only <code>GET</code> image tiles for the map background.
            </li>
          </ol>
        </div>

        <div className="modal-step">
          <strong>Strict Browser Protections:</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            <li>
              <strong>Zero local persistence:</strong> Coordinates are never written to{' '}
              <code>localStorage</code>, <code>sessionStorage</code>, <code>IndexedDB</code>, or
              cookies, and are wiped on Reset or tab close.
            </li>
            <li>
              <strong>Content Security Policy (CSP):</strong> HTTP headers restrict outbound
              connections strictly to this app&apos;s origin, read-only map tile servers, and (if
              configured) the single cookieless analytics endpoint.
            </li>
            <li>
              <strong>Built-in Home Privacy Mask:</strong> Clip routes within 1–5 km of your
              chosen or auto-detected home point before exporting.
            </li>
          </ul>
        </div>

        <div className="modal-step">
          <strong>Copyright-Safe Free Sources ($0 / Zero API Keys):</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            <li>
              <strong>Map Imagery:</strong> Keyless Esri World Dark Gray / Light Gray / World
              Imagery / World Topo tiles with visible attribution rendered on every frame and export.
            </li>
            <li>
              <strong>Real On-Land Routes (Optional):</strong> Land trips (Drive, Train, Bike,
              Walk) snap onto real OpenStreetMap roads &amp; coastlines via free keyless{' '}
              <strong>OSRM</strong> (<code>router.project-osrm.org</code>) so coastal legs never
              cut across the ocean.
            </li>
            <li>
              <strong>Global Village / Town / City Search:</strong> Manual Trip Builder searches
              worldwide OpenStreetMap data via free keyless <strong>Photon</strong> (
              <code>photon.komoot.io</code>) — covering villages, mandals, taluks, towns, and
              cities.
            </li>
            <li>
              <strong>Town / Village Names &amp; Landmark Photos (Optional):</strong> Names are
              resolved via free keyless <strong>BigDataCloud</strong> client-side geocoding
              (rounded to ~550 m / <code>0.005°</code>), and landmark photos come from{' '}
              <strong>Wikipedia &amp; Wikimedia Commons</strong> strictly filtered to{' '}
              <strong>Public Domain, CC0, CC BY, and CC BY-SA</strong> licenses only (NC/ND/Fair
              Use/All-Rights-Reserved photos are rejected). Author &amp; license credit is displayed
              right inside every photo card.
            </li>
            <li>
              <strong>Your Own Local Trip Photos:</strong> Click <strong>+ Photo</strong> on any
              trip inside the <strong>Trips</strong> tab to show your personal photo near the dot —
              kept 100% in browser RAM, never uploaded, with zero third-party copyright.
            </li>
            <li>
              <strong>Privacy for Landmarks:</strong> Disabled by default for personal files. When
              enabled, coordinates are rounded to ~11 km (<code>0.1°</code>) and points inside your
              Home Privacy Mask are never queried.
            </li>
          </ul>
        </div>

        <div className="modal-step">
          <strong>India Readiness &amp; Map Borders Note:</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            <li>
              <strong>Border-Free Option:</strong> Global base map providers may depict some
              international boundaries differently from official Survey of India maps. When sharing
              public Reels / YouTube Shorts / WhatsApp Status covering northern or northeastern
              India, choose <strong>Satellite Cinematic</strong> — it shows natural aerial terrain
              with <strong>no political border lines</strong> drawn.
            </li>
            <li>
              <strong>Privacy &amp; Data Protection:</strong> Zero location data leaves your device
              or is stored on any server, keeping personal data handling minimal and aligned with
              India&apos;s DPDP Act privacy-by-design principles.
            </li>
            <li>
              <strong>100% Free Worldwide:</strong> No API keys, no credit card, and no paid
              subscriptions needed in India. Use <code>720p</code> export for smaller WhatsApp
              Status files (default <code>28s</code> already fits the 30-second limit).
            </li>
          </ul>
        </div>

        <div className="modal-step">
          <strong>Transparent Anonymous Usage Analytics:</strong>
          <p style={{ margin: '6px 0 0' }}>
            We only count anonymous page visits and export format counts (by hour/day) with no
            cookies or personal identifiers. Your <code>Timeline.json</code> file is never
            uploaded or logged.
          </p>
        </div>

        <div className="modal-step" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span>
            <strong>Open Source (MIT):</strong> Audit the code directly on GitHub.
          </span>
          <a
            href="https://github.com/surendrary123/timeline-reel-studio"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm"
            style={{ textDecoration: 'none' }}
          >
            github.com/surendrary123
          </a>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className="btn btn-primary" onClick={onClose}>
            <CheckCircle2 size={14} /> Got it
          </button>
        </div>
      </div>
    </div>
  );
}

export function ExportGuideModal({ open, onClose }: ModalProps) {
  const [osTab, setOsTab] = useState<'android' | 'ios' | 'takeout'>('android');
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Smartphone size={20} color="#00f5d4" />
            <h2 className="modal-title">How to get your Timeline.json</h2>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="grid-3">
          <button
            className={`option-tile ${osTab === 'android' ? 'active' : ''}`}
            onClick={() => setOsTab('android')}
          >
            Android
          </button>
          <button
            className={`option-tile ${osTab === 'ios' ? 'active' : ''}`}
            onClick={() => setOsTab('ios')}
          >
            iPhone / iOS
          </button>
          <button
            className={`option-tile ${osTab === 'takeout' ? 'active' : ''}`}
            onClick={() => setOsTab('takeout')}
          >
            Legacy Takeout
          </button>
        </div>

        {osTab === 'android' && (
          <div className="modal-step">
            <strong>Android (On-Device Google Maps Timeline)</strong>
            <ol style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              <li>Open your phone&apos;s <strong>Settings</strong> app.</li>
              <li>
                Tap <strong>Location → Location Services → Timeline</strong>.
              </li>
              <li>
                Tap <strong>Export Timeline data</strong>.
              </li>
              <li>
                Save the generated <code>Timeline.json</code> file (or AirDrop / Quick Share it to
                your computer).
              </li>
              <li>Drop it straight into Timeline Reel Studio — no unzipping needed!</li>
            </ol>
          </div>
        )}

        {osTab === 'ios' && (
          <div className="modal-step">
            <strong>iPhone / iOS (Google Maps App)</strong>
            <ol style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              <li>Open <strong>Google Maps</strong>.</li>
              <li>Tap your <strong>Profile picture</strong> (top right).</li>
              <li>
                Tap <strong>Your Timeline → More (⋮) → Location &amp; privacy settings</strong>.
              </li>
              <li>
                Scroll to <strong>Export Timeline data</strong> and save <code>Timeline.json</code>{' '}
                to Files or iCloud Drive.
              </li>
              <li>Select the file in Timeline Reel Studio to render locally.</li>
            </ol>
          </div>
        )}

        {osTab === 'takeout' && (
          <div className="modal-step">
            <strong>Older Google Takeout Exports</strong>
            <p style={{ margin: '6px 0 0' }}>
              If you previously downloaded an archive from <code>takeout.google.com</code>, unzip it
              and load either:
            </p>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              <li>
                Any yearly/monthly file containing <code>timelineObjects</code> (e.g.{' '}
                <code>2024_AUGUST.json</code>)
              </li>
              <li>
                Or <code>Records.json</code> / <code>Location History.json</code> (raw{' '}
                <code>locations</code> array)
              </li>
            </ul>
            <p style={{ margin: '8px 0 0', color: '#94a3b8' }}>
              All three Google schemas are auto-detected inside our local Web Worker parser.
            </p>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
