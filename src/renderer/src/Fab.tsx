/** The round "+" button at the bottom right of a page. */
export default function Fab({ label, onClick }: { label: string; onClick(): void }): React.JSX.Element {
  return (
    <button className="fab" title={label} aria-label={label} onClick={onClick}>
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        <path d="M12 4v16M4 12h16" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
    </button>
  )
}
