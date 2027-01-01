import blackboxLogo from '../assets/blackbox-logo.png';
import infiniteIdeasLogo from '../assets/infinite-ideas.jpg';

/** Developer credit link. Opens in the user's normal web browser. */
export const BLACKBOX_URL = 'https://blackboxtech.online';

/**
 * Developer credit. BLACK-BOX part opens https://blackboxtech.online in the web browser.
 * Default: one line — "Developed by BLACK-BOX TECH & INFINITE IDEAS", with both logos.
 * stacked: "Developed by" on top, then the two companies under it, each with its logo on the left.
 */
export default function BrandCredit({ className = '', style, stacked = false }: { className?: string; style?: React.CSSProperties; stacked?: boolean }) {
  if (stacked) {
    return (
      <div className={`brand-credit-wrap stacked ${className}`} style={style}>
        <span className="credit-title">Developed by</span>
        <div className="credit-rows">
          <a
            className="brand-credit"
            href={BLACKBOX_URL}
            target="_blank"
            rel="noreferrer noopener"
            title="BLACK-BOX TECH. Open blackboxtech.online."
            aria-label="BLACK-BOX TECH. Open blackboxtech.online."
          >
            <span className="brand-credit-logo">
              <img src={blackboxLogo} alt="BLACK-BOX TECH logo" draggable={false} />
            </span>
            <b>BLACK-BOX TECH</b>
          </a>
          <span className="collab-credit" title="In collaboration with Infinite Ideas">
            <span className="collab-credit-logo">
              <img src={infiniteIdeasLogo} alt="Infinite Ideas logo" draggable={false} />
            </span>
            <b>INFINITE IDEAS</b>
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className={`brand-credit-wrap ${className}`} style={style}>
      <a
        className="brand-credit"
        href={BLACKBOX_URL}
        target="_blank"
        rel="noreferrer noopener"
        title="Developed by BLACK-BOX TECH. Open blackboxtech.online."
        aria-label="Developed by BLACK-BOX TECH. Open blackboxtech.online."
      >
        <span className="brand-credit-logo">
          <img src={blackboxLogo} alt="BLACK-BOX TECH logo" draggable={false} />
        </span>
        <span>Developed by <b>BLACK-BOX TECH</b></span>
      </a>
      <span className="credit-amp" aria-hidden>&amp;</span>
      <span className="collab-credit" title="In collaboration with Infinite Ideas">
        <span className="collab-credit-logo">
          <img src={infiniteIdeasLogo} alt="Infinite Ideas logo" draggable={false} />
        </span>
        <b>INFINITE IDEAS</b>
      </span>
    </div>
  );
}
