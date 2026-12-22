// Minimal monochrome line-icon set (Lucide-style, 24px grid). Inherits `currentColor`, zero dependencies.
import type { CSSProperties, ReactNode } from 'react'

const P = {
  camera: <><path d="M3 8.5A2.5 2.5 0 0 1 5.5 6H7l1.5-2h7L17 6h1.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" /><circle cx="12" cy="13" r="3.5" /></>,
  video: <><rect x="2.5" y="6" width="13" height="12" rx="2.5" /><path d="m15.5 10.5 6-3.5v10l-6-3.5" /></>,
  grid: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></>,
  activity: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  feed: <><rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><path d="M15 3.5v17M7 8h4.5M7 12h4.5M7 16h3" /></>,
  bolt: <path d="M13 2.5 4.5 13.5H12l-1 8 8.5-11H12z" />,
  settings: <><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></>,
  sliders: <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4" />,
  lock: <><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" /></>,
  play: <path d="M7 4.5v15l12-7.5z" />,
  pause: <path d="M8 5v14M16 5v14" />,
  volume: <><path d="M4 9.5h3l5-4v13l-5-4H4z" /><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" /></>,
  volumeOff: <><path d="M4 9.5h3l5-4v13l-5-4H4z" /><path d="m16 9.5 5 5M21 9.5l-5 5" /></>,
  popout: <><path d="M14 4h6v6M20 4l-8.5 8.5" /><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" /></>,
  fullscreen: <path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15" />,
  expand: <path d="M15 4h5v5M20 4l-6 6M9 20H4v-5M4 20l6-6" />,
  snapshot: <><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" /><circle cx="12" cy="12" r="3.5" /></>,
  refresh: <><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 3.5V8h4.5" /><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20.5V16h-4.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></>,
  link: <><path d="M10 13.5a4 4 0 0 0 5.7.3l3-3a4 4 0 0 0-5.7-5.6l-1.5 1.5" /><path d="M14 10.5a4 4 0 0 0-5.7-.3l-3 3a4 4 0 0 0 5.7 5.6l1.5-1.5" /></>,
  hub: <><path d="m12 3 9 4.5-9 4.5-9-4.5z" /><path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5" /></>,
  home: <><path d="M3.5 10.5 12 3.5l8.5 7" /><path d="M5.5 9v10.5h13V9" /><path d="M10 19.5V14h4v5.5" /></>,
  plug: <><path d="M9 2.5v5M15 2.5v5" /><path d="M6 7.5h12v3a6 6 0 0 1-12 0z" /><path d="M12 16.5v5" /></>,
  shield: <path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z" />,
  shieldCheck: <><path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z" /><path d="m9 12 2.2 2.2L15.5 10" /></>,
  bell: <><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9" /><path d="M10.3 20a2 2 0 0 0 3.4 0" /></>,
  bellOff: <><path d="M8.7 3.9A6 6 0 0 1 18 9c0 2.8.6 4.6 1.2 5.8M17 16.5H3.5S6 15 6 9c0-.6.1-1.2.3-1.8" /><path d="M10.3 20a2 2 0 0 0 3.4 0M3 3l18 18" /></>,
  doorbell: <><rect x="7" y="2.5" width="10" height="19" rx="5" /><circle cx="12" cy="14" r="2.5" /><path d="M10.5 7h3" /></>,
  sparkles: <><path d="M12 3.5c.6 4.2 2.3 6 6.5 6.5-4.2.6-5.9 2.3-6.5 6.5-.6-4.2-2.3-5.9-6.5-6.5 4.2-.5 5.9-2.3 6.5-6.5z" /><path d="M18.5 15.5c.3 1.8 1 2.6 2.5 3-1.5.3-2.2 1-2.5 2.5-.3-1.5-1-2.2-2.5-2.5 1.5-.4 2.2-1.2 2.5-3z" /></>,
  window: <><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M3 9h18M6.5 6.8h.01M9 6.8h.01" /></>,
  lifeBuoy: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3.5" /><path d="m5.6 5.6 3.9 3.9M14.5 14.5l3.9 3.9M14.5 9.5l3.9-3.9M5.6 18.4l3.9-3.9" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.5h.01" /></>,
  upload: <><path d="M12 15.5v-11M7.5 9 12 4.5 16.5 9" /><path d="M4 16.5v2A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-2" /></>,
  external: <><path d="M13.5 4H20v6.5M20 4l-9 9" /><path d="M18 14.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h3.5" /></>,
  download: <><path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5" /><path d="M4 16.5v2A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-2" /></>,
  trash: <><path d="M4 6.5h16M9.5 6.5V4.5h5v2M6 6.5l1 13a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5l1-13" /><path d="M10 10.5v6M14 10.5v6" /></>,
  folder: <path d="M3.5 7A2 2 0 0 1 5.5 5h4l2 2.5h7A2 2 0 0 1 20.5 9.5v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />,
  zip: <><path d="M14.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7.5z" /><path d="M14.5 3v4.5H19M10 3v2M10 7v2M10 11v2" /><rect x="8.5" y="14" width="3" height="3.5" rx="1" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  cpu: <><rect x="6" y="6" width="12" height="12" rx="2" /><rect x="9.5" y="9.5" width="5" height="5" rx=".8" /><path d="M9.5 2.5V6M14.5 2.5V6M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5" /></>,
  gpu: <><rect x="2.5" y="6" width="19" height="11" rx="2" /><circle cx="9" cy="11.5" r="2.5" /><path d="M14.5 9.5h4M14.5 13.5h4M5.5 17v3M10 17v3" /></>,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.6 3.4M6.6 6.6C4 8.3 2.5 12 2.5 12S6 18.5 12 18.5c1.9 0 3.5-.6 4.9-1.5" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" /></>,
  person: <><circle cx="12" cy="7.5" r="3.5" /><path d="M5 20.5a7 7 0 0 1 14 0" /></>,
  walk: <><circle cx="13" cy="4.5" r="1.8" /><path d="m9.5 21 2.5-6.5 3 3V21M7 12l2-4 4-.5 2.5 3.5 2.5 1M12 14.5l1-7" /></>,
  car: <><path d="M5 16.5V12l2-5h10l2 5v4.5" /><path d="M3.5 12h17v4.5h-17z" /><path d="M6 16.5v2.5M18 16.5v2.5M7 14.3h.01M17 14.3h.01" /></>,
  paw: <><circle cx="6" cy="10" r="1.8" /><circle cx="9.5" cy="5.8" r="1.8" /><circle cx="14.5" cy="5.8" r="1.8" /><circle cx="18" cy="10" r="1.8" /><path d="M12 11.5c-2.5 0-5.5 4.5-5.5 6.5 0 1.5 1.2 2.5 2.7 2.5 1.2 0 1.8-.6 2.8-.6s1.6.6 2.8.6c1.5 0 2.7-1 2.7-2.5 0-2-3-6.5-5.5-6.5" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  crop: <><path d="M6 2.5V16a2 2 0 0 0 2 2h13.5" /><path d="M2.5 6H16a2 2 0 0 1 2 2v13.5" /></>,
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5" />,
  battery: <><rect x="2.5" y="7" width="17" height="10" rx="2.5" /><path d="M22 10.5v3M6 10.5v3M9.5 10.5v3" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  alert: <><path d="M10.3 4 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0" /><path d="M12 9.5v4M12 17h.01" /></>,
  chevronRight: <path d="m9 5 7 7-7 7" />,
  chevronLeft: <path d="m15 5-7 7 7 7" />,
  chevronDown: <path d="m5 9 7 7 7-7" />,
  chevronUp: <path d="m5 15 7-7 7 7" />,
  star: <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z" />,
  layout: <><rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><path d="M3.5 10h17M10 10v10.5" /></>,
  rewind: <><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" /><path d="M3.5 3.5V8H8M12 8v4l3 2" /></>,
  wrench: <path d="M14.7 6.3a4.5 4.5 0 0 0 5.6 5.6L21 11a6 6 0 0 1-7.6 6.1L7 23.5 3.5 20l6.4-6.4A6 6 0 0 1 16 6l-.7.7-.6.6" />,
  send: <path d="M21 3 10 14M21 3l-6.5 18-3.5-7-7-3.5z" />,
  clipboard: <><rect x="5" y="4.5" width="14" height="16.5" rx="2" /><path d="M9 4.5V3.5h6v1M9 11h6M9 15h4" /></>,
  key: <><circle cx="8" cy="15" r="4.5" /><path d="m11.2 11.8 9.3-9.3M17 6l2.5 2.5M14.5 8.5 16.5 10.5" /></>,
  user: <><circle cx="12" cy="9" r="3.5" /><path d="M6 19a6.5 6.5 0 0 1 12 0" /><circle cx="12" cy="12" r="9" /></>,
  history: <><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" /><path d="M3.5 3.5V8H8M12 8v4.5l3 1.5" /></>,
  zone: <><rect x="3.5" y="3.5" width="17" height="17" rx="2" strokeDasharray="3 3" /><rect x="8" y="8" width="8" height="8" rx="1.5" /></>,
  signal: <><path d="M5 12a7 7 0 0 1 14 0M8 12a4 4 0 0 1 8 0" /><circle cx="12" cy="12" r="1" /><path d="M12 13v8" /></>,
  minus: <path d="M5 12h14" />,
  keyboard: <><rect x="2.5" y="6" width="19" height="12" rx="2.5" /><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M6.5 14h.01M17.5 14h.01M9.5 14h5" /></>,
  filter: <path d="M4 5.5h16l-6.2 7.3v5.4l-3.6 1.8v-7.2z" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  pin: <><path d="M9 3.5h6l-1 6 3.5 3.5h-11L10 9.5z" /><path d="M12 13v7.5" /></>,
  grip: <><circle cx="9" cy="6" r=".9" /><circle cx="15" cy="6" r=".9" /><circle cx="9" cy="12" r=".9" /><circle cx="15" cy="12" r=".9" /><circle cx="9" cy="18" r=".9" /><circle cx="15" cy="18" r=".9" /></>
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof P

export const isIconName = (v: unknown): v is IconName => typeof v === 'string' && Object.prototype.hasOwnProperty.call(P, v)

/** Accepts an icon name (`"camera"`) or any node (`<Icon … />`, a monogram…) for slots like card/row icons. */
export function renderIcon(icon: ReactNode, size = 16): ReactNode {
  return isIconName(icon) ? <Icon name={icon} size={size} /> : icon
}

export function Icon(props: { name: IconName; size?: number; className?: string; style?: CSSProperties; strokeWidth?: number; title?: string }): React.JSX.Element {
  const size = props.size ?? 16
  return (
    <svg className={`icon${props.className ? ' ' + props.className : ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={props.strokeWidth ?? 1.65} strokeLinecap="round" strokeLinejoin="round" style={props.style}
      aria-hidden={props.title ? undefined : true} role={props.title ? 'img' : undefined} focusable="false">
      {props.title && <title>{props.title}</title>}
      {P[props.name]}
    </svg>
  )
}
