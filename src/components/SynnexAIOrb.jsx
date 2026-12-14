import { useState } from 'react';

export default function SynnexAIOrb() {
  const [open, setOpen] = useState(false);

  function handlePointerMove(event) {
    if (event.pointerType === 'touch') return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) / bounds.width - 0.5) * 2;
    const y = ((event.clientY - bounds.top) / bounds.height - 0.5) * 2;
    event.currentTarget.style.setProperty('--orb-pointer-x', `${x * 9}deg`);
    event.currentTarget.style.setProperty('--orb-pointer-y', `${y * -9}deg`);
  }

  function resetPointer(event) {
    event.currentTarget.style.setProperty('--orb-pointer-x', '0deg');
    event.currentTarget.style.setProperty('--orb-pointer-y', '0deg');
  }

  return (
    <section className={`synnex-ai-zone${open ? ' is-open' : ''}`} aria-label="SYNNEX AI">
      <button
        type="button"
        className="synnex-ai-orb"
        aria-label={open ? 'Close SYNNEX AI panel' : 'Open SYNNEX AI panel'}
        aria-expanded={open}
        aria-controls="synnex-ai-panel"
        onClick={() => setOpen((value) => !value)}
        onPointerMove={handlePointerMove}
        onPointerLeave={resetPointer}
      >
        <span className="ai-orb-halo ai-orb-halo-one" aria-hidden="true" />
        <span className="ai-orb-halo ai-orb-halo-two" aria-hidden="true" />
        <span className="ai-orb-body" aria-hidden="true">
          <span className="ai-orb-sheen" />
          <span className="ai-orb-contour ai-orb-contour-one" />
          <span className="ai-orb-contour ai-orb-contour-two" />
          <span className="ai-orb-core-mark">S</span>
        </span>
        <span className="ai-orb-label">SYNNEX AI</span>
        <span className="ai-orb-caption">{open ? 'CORE ACTIVE' : 'TAP TO ACTIVATE'}</span>
      </button>

      {open && (
        <div className="synnex-ai-panel" id="synnex-ai-panel" role="region" aria-label="SYNNEX AI status">
          <div className="synnex-ai-panel-heading">
            <div>
              <span className="ai-panel-eyebrow">INTELLIGENCE LAYER</span>
              <h2>SYNNEX AI</h2>
            </div>
            <button
              type="button"
              className="ai-panel-close"
              aria-label="Close SYNNEX AI panel"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </div>
          <p className="ai-panel-message">
            Your class assistant interface is ready. Connect an AI provider to enable live conversations.
          </p>
          <div className="ai-connection-status">
            <span className="ai-status-dot" />
            <span>Interface ready</span>
            <span className="ai-status-divider">·</span>
            <span>AI engine not connected</span>
          </div>
        </div>
      )}
    </section>
  );
}
