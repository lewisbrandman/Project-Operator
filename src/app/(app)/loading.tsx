export default function Loading() {
  return (
    <div aria-busy="true" aria-live="polite">
      <div className="loading-bar" role="progressbar" aria-label="Loading" />
      <div className="tiles three">
        <div className="tile skeleton" style={{ height: 132 }} />
        <div className="tile skeleton" style={{ height: 132 }} />
        <div className="tile skeleton" style={{ height: 132 }} />
      </div>
    </div>
  );
}
