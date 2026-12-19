import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Wallet, LogOut, ChevronDown, PlusCircle, Compass, MessagesSquare } from 'lucide-react';
import { useStellar } from '../context/StellarContext';
import { useCopilot } from '../context/useCopilot';
import { CROWDFUND_CONTRACT_ID } from '../config';
import { BrowseCampaignsModal } from './CampaignModals';

const REPO = 'https://github.com/HarK-github/EscrowCrowd_App';

export function Navbar() {
  const { pubKey, balance, isConnecting, connectWallet, disconnectWallet, activeContractId, globalCampaigns, setActiveContractId } = useStellar();
  const { toggleChat, messages, workspaceView, setWorkspaceView } = useCopilot();
  const location = useLocation();
  const isDashboard = location.pathname === '/dashboard';
  const isLanding = location.pathname === '/';

  const [isBrowseModalOpen, setIsBrowseModalOpen] = useState(false);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);

  const campaigns = globalCampaigns ?? [];
  const activeTitle = activeContractId === CROWDFUND_CONTRACT_ID
    ? 'Official Campaign'
    : campaigns.find((c) => c.id === activeContractId)?.title || 'Custom Campaign';

  const hasDraft = messages.some((m) => !!m.draft);

  return (
    <>
      <nav className="fixed top-0 inset-x-0 z-40 px-3 sm:px-6 pt-3 pointer-events-none">
        <div className="pointer-events-auto max-w-6xl mx-auto flex items-center justify-between gap-2 sm:gap-4 rounded-full border border-white/12 bg-[#16121b]/65 backdrop-blur-2xl shadow-[0_12px_36px_-14px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.08)] px-3.5 sm:px-5 py-2 whitespace-nowrap">
          <div className="flex items-center gap-2 sm:gap-3.5 min-w-0">
            <Link to="/" className="flex items-center gap-2 shrink-0">
              <span className="text-lg sm:text-xl font-black tracking-[-0.055em] text-foreground">
                Accord<span className="font-serif italic font-normal tracking-normal text-accent">.</span>
              </span>
            </Link>

            {isLanding && (
              <div className="hidden md:flex items-center gap-5 text-xs font-medium text-muted-foreground pl-2">
                <a href="#flow" className="hover:text-foreground transition-colors">
                  How it works
                </a>
                <a href="#live" className="hover:text-foreground transition-colors">
                  Live campaigns
                </a>
                <a
                  href={REPO}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-foreground transition-colors"
                >
                  Source
                </a>
              </div>
            )}

            {pubKey && !isDashboard && (
              <Link
                to="/dashboard"
                className="px-3 py-1 rounded-full text-xs font-semibold bg-white/[0.08] hover:bg-white/[0.14] border border-white/12 text-foreground transition-colors shrink-0"
              >
                Dashboard
              </Link>
            )}

            {pubKey && isDashboard && (
              <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                <div className="relative min-w-0">
                  <button
                    type="button"
                    onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                    className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1 text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] rounded-full transition-colors border border-white/12 max-w-[130px] sm:max-w-[180px] text-foreground"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
                    <span className="truncate">{activeTitle}</span>
                    <ChevronDown size={13} className={`shrink-0 transition-transform ${isDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {isDropdownOpen && (
                    <div className="absolute top-full left-0 mt-2 w-64 bg-[#221d27] border border-white/20 rounded-2xl shadow-2xl overflow-hidden py-1.5 z-50">
                      <div className="px-3.5 py-2 text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">
                        Select Campaign
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setActiveContractId(CROWDFUND_CONTRACT_ID);
                          setWorkspaceView('campaign');
                          setIsDropdownOpen(false);
                        }}
                        className={`w-full text-left px-4 py-2 text-sm hover:bg-white/10 transition-colors flex items-center gap-2 ${activeContractId === CROWDFUND_CONTRACT_ID ? 'text-accent font-semibold' : 'text-foreground'}`}
                      >
                        Official Campaign
                      </button>

                      {globalCampaigns.length > 0 && <div className="h-px bg-white/10 my-1 mx-3" />}

                      {globalCampaigns.slice(0, 5).map((c) => (
                        <button
                          type="button"
                          key={c.id}
                          onClick={() => {
                            setActiveContractId(c.id);
                            setWorkspaceView('campaign');
                            setIsDropdownOpen(false);
                          }}
                          className={`w-full text-left px-4 py-2 text-sm hover:bg-white/10 transition-colors flex items-center gap-2 truncate ${activeContractId === c.id ? 'text-accent font-semibold' : 'text-foreground'}`}
                          title={c.id}
                        >
                          <span className="truncate">{c.title}</span>
                        </button>
                      ))}

                      <div className="h-px bg-white/10 my-1 mx-3" />

                      <button
                        type="button"
                        onClick={() => {
                          setWorkspaceView('launch');
                          setIsDropdownOpen(false);
                        }}
                        className="w-full text-left px-4 py-2 text-sm hover:bg-white/10 transition-colors flex items-center gap-2 text-accent font-medium"
                      >
                        <PlusCircle size={15} /> Launch New...
                      </button>
                      <button
                        type="button"
                        onClick={() => { setIsBrowseModalOpen(true); setIsDropdownOpen(false); }}
                        className="w-full text-left px-4 py-2 text-sm hover:bg-white/10 transition-colors flex items-center gap-2 text-foreground"
                      >
                        <Compass size={15} /> Browse All Campaigns...
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setIsBrowseModalOpen(true)}
                  className="hidden md:inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors shrink-0"
                >
                  <Compass size={13} /> Explore
                </button>

                <button
                  type="button"
                  onClick={() => setWorkspaceView(workspaceView === 'launch' ? 'campaign' : 'launch')}
                  className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold transition-colors shrink-0 ${
                    workspaceView === 'launch'
                      ? 'bg-white/[0.08] text-foreground border border-white/15 hover:bg-white/[0.15]'
                      : 'bg-accent text-accent-foreground hover:bg-[#f7c96a]'
                  }`}
                >
                  <PlusCircle size={13} /> {workspaceView === 'launch' ? 'Back' : 'Launch'}
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleChat}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-full text-xs font-semibold bg-accent/15 hover:bg-accent/25 border border-accent/40 text-accent transition-colors"
              title="Open AI Copilot Chat"
            >
              <MessagesSquare size={13} />
              <span className="hidden sm:inline">Copilot</span>
              {hasDraft && <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />}
            </button>

            {pubKey ? (
              <>
                <div
                  className="hidden sm:flex items-center border border-white/12 bg-white/[0.05] rounded-full py-1 px-3 text-xs"
                  title={balance === 'Not Funded' ? 'Unfunded · 0 XLM' : balance ? `${balance} XLM` : 'Loading balance'}
                >
                  <Wallet size={12} className="text-muted-foreground mr-1.5" />
                  <span className="font-mono text-foreground mr-2 pr-2 border-r border-white/15">
                    {pubKey.slice(0, 4)}…{pubKey.slice(-4)}
                  </span>
                  <span className="font-semibold text-accent font-mono">
                    {balance === 'Not Funded' ? '0 XLM' : balance ? `${balance} XLM` : <span className="w-3 h-3 border-2 border-accent/30 border-t-accent rounded-full animate-spin inline-block" />}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={disconnectWallet}
                  className="p-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.14] border border-white/12 text-foreground transition-colors"
                  title="Disconnect Wallet"
                  aria-label="Disconnect"
                >
                  <LogOut size={14} />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={connectWallet}
                disabled={isConnecting}
                className="bg-accent hover:bg-[#f7c96a] text-accent-foreground px-3.5 py-1 rounded-full text-xs font-semibold transition-colors flex items-center gap-1.5 disabled:opacity-60"
              >
                <Wallet size={13} /> {isConnecting ? 'Connecting…' : 'Connect Wallet'}
              </button>
            )}
          </div>
        </div>
      </nav>

      <BrowseCampaignsModal
        isOpen={isBrowseModalOpen}
        onClose={() => setIsBrowseModalOpen(false)}
      />
    </>
  );
}
