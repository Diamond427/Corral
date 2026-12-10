type IconProps = { size?: number }

function Stroke({ size = 18, children }: IconProps & { children: React.ReactNode }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

/** The app icon (simplified small-size variant of build/icon.svg, made by scripts/make-icon.cjs). */
export function AppIcon({ size = 18 }: IconProps): React.JSX.Element {
  return (
    <svg viewBox="0 0 256 256" width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id="app-icon-bg" x1="0" y1="0" x2="0" y2="256" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#252c38" />
          <stop offset="1" stopColor="#11151b" />
        </linearGradient>
        <linearGradient id="app-icon-g" x1="40" y1="40" x2="216" y2="216" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#a6eb32" />
          <stop offset="1" stopColor="#5f9a00" />
        </linearGradient>
      </defs>
      <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#app-icon-bg)" />
      <rect x="40" y="40" width="176" height="176" rx="34" fill="#0c0f13" stroke="url(#app-icon-g)" strokeWidth="20" />
      <path
        d="M98.4 95.2L127 123.8L98.4 152.4"
        fill="none"
        stroke="#fff"
        strokeWidth="22"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M135.8 158H167" stroke="#a6eb32" strokeWidth="22" strokeLinecap="round" />
    </svg>
  )
}

export const DashboardIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
  </Stroke>
)

export const ProgramsIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
    <path d="M4 7.5l8 4.5 8-4.5M12 12v9" />
  </Stroke>
)

export const ChecksIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M12 3l7.5 3v5.5c0 4.5-3.2 8.3-7.5 9.5-4.3-1.2-7.5-5-7.5-9.5V6z" />
    <path d="M8.5 12l2.5 2.5 4.5-5" />
  </Stroke>
)

export const ActionsIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M13 2.5L4.5 13.5H12l-1 8 8.5-11H12z" />
  </Stroke>
)

export const CampaignsIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <rect x="3.5" y="4" width="17" height="16" rx="2" />
    <path d="M3.5 9.5h17M9 9.5V20M14.8 9.5V20M3.5 14.8h17" />
  </Stroke>
)

export const SettingsIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </Stroke>
)

export const LockIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
  </Stroke>
)

export const LeftPanelIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
  </Stroke>
)

export const RightPanelIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M15 4v16" />
  </Stroke>
)

export const FolderIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
  </Stroke>
)

export const FileIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z" />
    <path d="M14 3.5v5h5" />
  </Stroke>
)

export const UpIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </Stroke>
)

export const HomeIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M4 11l8-7 8 7M6 9.5V20h12V9.5" />
  </Stroke>
)

export const RefreshIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" />
  </Stroke>
)

export const UploadIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M12 15V4M7 9l5-5 5 5M4.5 15v3.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V15" />
  </Stroke>
)

export const DownloadIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M12 4v11M7 10l5 5 5-5M4.5 15v3.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V15" />
  </Stroke>
)

export const EditIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M15.5 4.5l4 4L8 20H4v-4z" />
    <path d="M13 7l4 4" />
  </Stroke>
)

export const FixIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z" />
  </Stroke>
)

export const RedoIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" />
  </Stroke>
)

export const PlayIcon = ({ size = 18 }: IconProps): React.JSX.Element => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.6-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor" />
  </svg>
)

export const TerminalIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M5 7l5 5-5 5M12 18h7" />
  </Stroke>
)

export const EyeIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
    <circle cx="12" cy="12" r="3" />
  </Stroke>
)

export const EyeOffIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.6 6.6C3.9 8.3 2.5 12 2.5 12S6 18.5 12 18.5c1.9 0 3.5-.6 4.9-1.5" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" />
  </Stroke>
)

/** File browser: keep the shown folder in sync with the terminal's working directory. */
export const FollowDirIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M4 5h3v14H4" />
    <path d="M7 12h6" />
    <polyline points="11 8 15 12 11 16" />
    <path d="M17 7h2a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-2" />
  </Stroke>
)

export const CloseIcon = (): React.JSX.Element => (
  <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
    <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
)

/** Open the current dialog as a tab in a new window. */
export const PopOutIcon = (p: IconProps): React.JSX.Element => (
  <Stroke {...p}>
    <path d="M9 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
    <path d="M14 3h7v7" />
    <path d="M21 3l-9 9" />
  </Stroke>
)
