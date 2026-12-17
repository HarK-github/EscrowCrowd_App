import React, { useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useStellar } from '../context/StellarContext';
import { useCopilot } from '../context/useCopilot';
import { ContractInfoPanel } from '../components/ContractInfoPanel';
import { ASCII_HAND_LEFT, ASCII_HAND_RIGHT } from '../assets/asciiHands';
import './landing.css';

const REPO = 'https://github.com/HarK-github/EscrowCrowd_App';
const RAMP = ' .,:;i1tfLCG08@';

// Draws one hand grid ('.' empty, '0'-'9' pale, 'a'-'j' gold) as glyphs sized to the canvas's wrapper.
function paintHand(el: HTMLCanvasElement, grid: string[]) {
  const ctx = el.getContext('2d');
  if (!ctx) return; // no canvas support (e.g. jsdom in tests)
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rows = grid.length;
  const cols = grid[0].length;
  const cssW = el.parentElement?.clientWidth ?? 0;
  const cellW = cssW / cols;
  const cellH = cellW * 1.18;
  el.width = Math.round(cssW * dpr);
  el.height = Math.round(rows * cellH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = `500 ${Math.max(5.5, cellW * 1.38).toFixed(1)}px monospace`;
  ctx.textBaseline = 'top';
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const ch = grid[r].charCodeAt(c);
      if (ch === 46) continue; // '.'
      const warm = ch >= 97;
      const lvl = warm ? ch - 97 : ch - 48;
      const glyph = RAMP[Math.min(RAMP.length - 1, Math.max(1, Math.round((lvl / 9) * (RAMP.length - 1))))];
      const alpha = 0.18 + (lvl / 9) * 0.72;
      ctx.fillStyle = warm
        ? `rgba(232, 176, 75, ${Math.min(0.88, alpha * 0.92).toFixed(3)})`
        : `rgba(226, 226, 232, ${Math.min(0.82, alpha * 0.8).toFixed(3)})`;
      ctx.fillText(glyph, c * cellW, r * cellH);
    }
  }
}

const STEPS = [
  ['Launch', 'A creator sets a goal and splits it into milestones.'],
  ['Back', 'Backers pledge XLM. It locks in the contract, not in anyone\'s wallet.'],
  ['Prove', 'Each milestone needs evidence. A verifier reviews it and backers can veto.'],
  ['Release or refund', 'Approved work gets paid. If a campaign fails, backers take their share back.'],
];

const ROWS = [
  ['Paid per milestone', 'Each release needs verified evidence and a closed veto window.'],
  ['Backers hold the veto', 'Block a release with a vote weighted by your stake.'],
  ['Refunds on demand', 'If a campaign fails, donors reclaim their share directly.'],
  ['Agents on a leash', 'AI verifies and donates within caps the chain enforces.'],
];

export function LandingPage() {
  const { pubKey, connectWallet, appError, isConnecting, campaign, globalCampaigns, activeContractId, setActiveContractId } =
    useStellar();
  const { openChat } = useCopilot();
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement>(null);

  // Connected wallets go straight to the dashboard; otherwise connect first.
  const primaryLabel = pubKey ? 'Open dashboard' : isConnecting ? 'Connecting…' : 'Connect wallet';
  const onPrimary = () => (pubKey ? navigate('/dashboard') : connectWallet());

  // Live data the context already loads without a wallet: the featured campaign's state and all campaigns.
  const campaigns = globalCampaigns ?? [];
  const featuredTitle = campaigns.find((x) => x.id === activeContractId)?.title || 'Featured campaign';
  const others = campaigns.filter((x) => x.id !== activeContractId).slice(0, 4);
  const progress = campaign && campaign.goal > 0 ? Math.min(100, (campaign.totalRaised / campaign.goal) * 100) : 0;
  const openCampaign = (id: string) => {
    setActiveContractId?.(id);
    onPrimary();
  };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const q = <T extends Element>(s: string) => root.querySelector<T>(s);
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const isMobile = () => window.matchMedia?.('(max-width: 860px)').matches ?? false;

    const leftArt = q<HTMLCanvasElement>('.hand__art--left');
    const rightArt = q<HTMLCanvasElement>('.hand__art--right');
    const paint = () => {
      if (leftArt) paintHand(leftArt, ASCII_HAND_LEFT);
      if (rightArt) paintHand(rightArt, ASCII_HAND_RIGHT);
    };
    paint();

    // Reveal on scroll.
    const revealables = root.querySelectorAll('.reveal');
    let io: IntersectionObserver | undefined;
    if (reduceMotion || !('IntersectionObserver' in window)) {
      revealables.forEach((el) => el.classList.add('is-in'));
    } else {
      io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-in');
              io?.unobserve(entry.target);
            }
          }
        },
        { threshold: 0.15, rootMargin: '0px 0px -40px 0px' }
      );
      revealables.forEach((el) => io!.observe(el));
    }

    // Scroll-driven motion, eased toward the real scroll position for a little inertia.
    const nav = q<HTMLElement>('.nav');
    const hero = q<HTMLElement>('.hero__content');
    const leftHand = q<HTMLElement>('.hand--left');
    const rightHand = q<HTMLElement>('.hand--right');
    const render = (y: number) => {
      nav?.classList.toggle('is-scrolled', y > 24);
      if (reduceMotion || !hero || !leftHand || !rightHand) return;
      const p = Math.min(1, Math.max(0, y / 680));
      const reach = p * (isMobile() ? 28 : 96);
      const tilt = p * 5.2;
      const fade = Math.max(0.18, 1 - p * 0.72).toFixed(3);
      leftHand.style.transform = `translate3d(${reach}px, ${p * 78}px, 0) rotate(${tilt}deg)`;
      rightHand.style.transform = `translate3d(${-reach}px, ${p * -48}px, 0) rotate(${-tilt}deg)`;
      leftHand.style.opacity = fade;
      rightHand.style.opacity = fade;
      const hp = Math.min(1, y / 580);
      hero.style.transform = `translate3d(0, ${(y * 0.5).toFixed(1)}px, 0) scale(${(1 - hp * 0.05).toFixed(4)})`;
      hero.style.opacity = Math.max(0, 1 - hp * 1.15).toFixed(3);
    };

    let target = window.scrollY;
    let current = target;
    let raf = 0;
    const step = () => {
      current += (target - current) * 0.14;
      if (Math.abs(target - current) < 0.15) current = target;
      render(current);
      raf = current === target ? 0 : requestAnimationFrame(step);
    };
    const onScroll = () => {
      target = window.scrollY;
      if (!raf) raf = requestAnimationFrame(step);
    };
    let resizeRaf = 0;
    const onResize = () => {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        paint();
        render(window.scrollY);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    render(current);

    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      cancelAnimationFrame(raf);
      cancelAnimationFrame(resizeRaf);
      io?.disconnect();
    };
  }, []);

  return (
    <div className="accord" ref={rootRef}>
      <div className="grain" aria-hidden="true" />

      <header className="nav">
        <div className="nav__inner ac-container">
          <a href="#top" className="nav__logo">Accord<em>.</em></a>
          <nav className="nav__links" aria-label="Primary">
            <a href="#flow">How it works</a>
            <a href="#live">Live campaigns</a>
            <button type="button" onClick={openChat}>AI Copilot</button>
            <a href={REPO} target="_blank" rel="noopener noreferrer">Source</a>
          </nav>
          <button type="button" onClick={onPrimary} className="btn btn--primary nav__cta" disabled={isConnecting}>
            {pubKey ? 'Dashboard' : 'Connect wallet'}
          </button>
        </div>
      </header>

      <main id="top">
        <section className="hero">
          <div className="hero__atmo" aria-hidden="true" />
          <div className="hero__dots dots" aria-hidden="true" />

          {/* Backer and creator reaching toward each other */}
          <div className="hand hand--left" aria-hidden="true"><canvas className="hand__art hand__art--left" /></div>
          <div className="hand hand--right" aria-hidden="true"><canvas className="hand__art hand__art--right" /></div>

          <div className="hero__content ac-container">
            <h1 className="hero__title reveal">
              Fund the work,<br /><em>not the promise.</em>
            </h1>
            <p className="hero__sub reveal" style={{ '--d': '120ms' } as React.CSSProperties}>
              Backer funds stay locked on-chain and are released milestone by milestone, only once the work
              is verified.
            </p>
            <div className="hero__ctas reveal" style={{ '--d': '220ms' } as React.CSSProperties}>
              <button type="button" onClick={onPrimary} className="btn btn--primary" disabled={isConnecting}>
                {primaryLabel}
              </button>
              <a href="#live" className="btn btn--ghost">See live campaigns</a>
              <button type="button" onClick={openChat} className="btn btn--ghost">
                Plan with AI
              </button>
            </div>
            {appError && <p className="hero__error" role="alert">{appError}</p>}
          </div>
        </section>

        <section className="mission dots" id="mission">
          <div className="ac-container">
            <h2 className="mission__title reveal">
              Trust that lives <em>on-chain</em>,<br />not in a pitch deck.
            </h2>
            <p className="mission__body reveal" style={{ '--d': '100ms' } as React.CSSProperties}>
              Every pledge sits in a contract no one can bend, including us. If a campaign fails, donors claim
              their refund directly.
            </p>
            <ul className="logos reveal" style={{ '--d': '160ms' } as React.CSSProperties} aria-label="Built on">
              <li className="logo logo--stellar">Stellar</li>
              <li className="logo logo--soroban"><em>Soroban</em></li>
              <li className="logo logo--ipfs">IPFS</li>
              <li className="logo logo--gemini">Gemini</li>
            </ul>
          </div>
        </section>

        <section className="flow" id="flow">
          <div className="ac-container">
            <h2 className="flow__title reveal">From pledge <em>to payout.</em></h2>
            <ol className="steps">
              {STEPS.map(([title, body], i) => (
                <li key={title} className="step reveal" style={{ '--d': `${i * 90}ms` } as React.CSSProperties}>
                  <span className="step__num" aria-hidden="true">{i + 1}</span>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="live" id="live">
          <div className="ac-container">
            <div className="features__head">
              <h2 className="features__title reveal">Live on <em>testnet.</em></h2>
              <p className="features__lede reveal" style={{ '--d': '100ms' } as React.CSSProperties}>
                {campaigns.length > 0
                  ? `${campaigns.length} campaign${campaigns.length === 1 ? '' : 's'} running on Stellar right now.`
                  : 'Real campaigns, read straight from the chain.'}
              </p>
            </div>

            <div className="live__grid">
              <article className="featured reveal">
                <h3 className="featured__title">{featuredTitle}</h3>
                {campaign ? (
                  <>
                    <p className="featured__amount">
                      <strong>{campaign.totalRaised}</strong> of {campaign.goal} XLM raised
                    </p>
                    <div className="bar" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100} aria-label="Funding progress">
                      <span style={{ width: `${progress}%` }} />
                    </div>
                    <p className="featured__meta">
                      <span className="featured__status">{campaign.status}</span>
                      {campaign.milestoneCount ? ` · ${campaign.milestoneCount} milestones` : ''}
                    </p>
                  </>
                ) : (
                  <p className="featured__meta">Loading live data…</p>
                )}
                <button type="button" onClick={onPrimary} className="btn btn--primary featured__cta" disabled={isConnecting}>
                  {campaign?.status === 'active'
                    ? pubKey ? 'Back this campaign' : 'Connect to back it'
                    : pubKey ? 'View in dashboard' : 'Connect to view'}
                </button>
              </article>

              {/* No reveal class: this list renders after data loads, so the observer set up on mount never sees it. */}
              {others.length > 0 && (
                <ul className="others">
                  {others.map((x) => (
                    <li key={x.id}>
                      <button type="button" className="others__item" onClick={() => openCampaign(x.id)}>
                        <span>{x.title}</span>
                        <span className="others__go">View</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>

        <section className="features" id="how">
          <div className="ac-container">
            <div className="features__head">
              <h2 className="features__title reveal">Two rules,<br /><em>enforced</em> by code.</h2>
              <p className="features__lede reveal" style={{ '--d': '100ms' } as React.CSSProperties}>
                Money only moves when the work is proven. Agents only act within limits the contract sets.
              </p>
            </div>
            <ol className="rows">
              {ROWS.map(([title, body], i) => (
                <li key={title} className="row reveal" style={{ '--d': `${i * 80}ms` } as React.CSSProperties}>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="contracts">
          <div className="ac-container">
            <ContractInfoPanel defaultExpanded={false} />
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="footer__mark" aria-hidden="true">Accord<em>.</em></div>
        <div className="ac-container">
          <ul className="footer__links">
            <li><a href={REPO} target="_blank" rel="noopener noreferrer">GitHub</a></li>
            <li><a href={`${REPO}/blob/main/docs/ARCHITECTURE.md`} target="_blank" rel="noopener noreferrer">Architecture</a></li>
            <li><a href={`${REPO}/blob/main/docs/THREAT_MODEL.md`} target="_blank" rel="noopener noreferrer">Threat model</a></li>
            <li><Link to="/dashboard">Launch app</Link></li>
          </ul>
        </div>
      </footer>
    </div>
  );
}
