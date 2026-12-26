export default function EmptyDescriptionHint({ isMbl }: { isMbl: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10 text-[color:var(--color-description-hint)]">
      <h2 className={isMbl ? "text-subheading font-bold" : undefined}>Add Description</h2>
      <p>{isMbl ? "Tip: Double tap to edit" : "Tip: Hit ENTER to edit mode or CTRL+D to jump here"}</p>
    </div>
  );
}
