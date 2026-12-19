import { describe, test, expect, afterEach, vi } from "vitest";
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { BrowserRouter, MemoryRouter } from 'react-router-dom';
import { LandingPage } from './LandingPage';
import { DashboardPage } from './DashboardPage';
import { CopilotProvider } from '../context/CopilotContext';
import { GlobalCopilotDock } from '../components/GlobalCopilotDock';
import { TESTNET_NATIVE_SAC } from '../config';
import { xlmToStroops } from '../hooks/useCrowdfundingContract';
import * as UseStellarModule from '../context/StellarContext';

global.IntersectionObserver = class IntersectionObserver {
  observe() { return null; }
  disconnect() { return null; }
  unobserve() { return null; }
};

// Mock the context hook completely to avoid loading its problematic dependencies in tests
vi.mock("../components/Toast", () => ({
  useToast: vi.fn(() => ({ toast: vi.fn() })),
}));

vi.mock('../context/StellarContext', () => ({
  useStellar: vi.fn(),
  StellarProvider: ({ children }: any) => <div>{children}</div>,
  CONTRACT_ID: 'MOCK_CONTRACT_ID',
  NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  server: {
    loadAccount: vi.fn(),
  },
  rpcServer: {},
}));

describe('Frontend Tests', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test('wallet-not-found error renders the correct message on LandingPage', () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: '',
      appError: 'Wallet not found. Please install Freighter.',
      connectWallet: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <LandingPage />
      </BrowserRouter>
    );

    expect(screen.getByText('Wallet not found. Please install Freighter.')).toBeInTheDocument();
  });

  test('donation form rejects a submission with insufficient balance on DashboardPage', async () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GABC123...',
      balance: '10', // User has 10 XLM
      campaign: {
        creator: 'GXYZ',
        deadline: Date.now() / 1000 + 3600,
        goal: 100,
        status: 'active',
        token: TESTNET_NATIVE_SAC,
        totalRaised: 50,
      },
      recentDonations: [],
      fetchBalance: vi.fn(),
      fetchCampaignState: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <DashboardPage />
      </BrowserRouter>
    );

    const input = screen.getByPlaceholderText('10');
    fireEvent.change(input, { target: { value: '20' } }); // Trying to donate 20 XLM

    const submitButton = screen.getByText('Donate Now');
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText('Insufficient XLM balance for this transaction.')).toBeInTheDocument();
    });
  });

  test('progress bar renders correct percentage given mock contract state', () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GABC123...',
      balance: '100',
      campaign: {
        creator: 'GXYZ',
        deadline: Date.now() / 1000 + 3600,
        goal: 100,
        status: 'active',
        token: TESTNET_NATIVE_SAC,
        totalRaised: 75,
      },
      recentDonations: [],
      fetchBalance: vi.fn(),
      fetchCampaignState: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <DashboardPage />
      </BrowserRouter>
    );

    // Check if the progress bar renders the correct text
    expect(screen.getByText((content, element) => element.textContent === '75 / 100 XLM')).toBeInTheDocument();
  });

  test('ContractInfoPanel renders and expands with contract verification details', () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: '',
      appError: '',
      connectWallet: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <LandingPage />
      </BrowserRouter>
    );

    const toggleButton = screen.getByRole('button', { name: /Toggle contract transparency panel/i });
    expect(toggleButton).toBeInTheDocument();

    // Expand the panel
    fireEvent.click(toggleButton);

    expect(screen.getByText('Deployed Contracts')).toBeInTheDocument();
    expect(screen.getByText(/active campaigns found on the network/i)).toBeInTheDocument();
  });

  test('donation form rejects zero or negative amounts with inline validation', async () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GABC123...',
      balance: '100',
      campaign: {
        creator: 'GXYZ',
        deadline: Date.now() / 1000 + 3600,
        goal: 100,
        status: 'active',
        token: TESTNET_NATIVE_SAC,
        totalRaised: 50,
      },
      recentDonations: [],
      fetchBalance: vi.fn(),
      fetchCampaignState: vi.fn(),
      addDonationEvent: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <DashboardPage />
      </BrowserRouter>
    );

    const input = screen.getByPlaceholderText('10');
    fireEvent.change(input, { target: { value: '0' } });

    await waitFor(() => {
      expect(screen.getByText('Amount must be greater than 0.')).toBeInTheDocument();
    });

    const submitButton = screen.getByRole('button', { name: /Donate Now/i });
    expect(submitButton).toBeDisabled();
  });

  test('activity feed and my transactions render donations and subtitles correctly', () => {
    const mockDonations = [
      {
        id: 'tx123456789012',
        donor: 'GABC1234567890',
        amount: 25,
        timestamp: new Date().toISOString(),
      },
      {
        id: 'tx987654321098',
        donor: 'GOTHERDONOR999',
        amount: 100,
        timestamp: new Date().toISOString(),
      }
    ];

    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GABC1234567890',
      balance: '100',
      campaign: {
        creator: 'GXYZ',
        deadline: Date.now() / 1000 + 3600,
        goal: 1000,
        status: 'active',
        token: TESTNET_NATIVE_SAC,
        totalRaised: 125,
      },
      recentDonations: mockDonations,
      fetchBalance: vi.fn(),
      fetchCampaignState: vi.fn(),
      addDonationEvent: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <DashboardPage />
      </BrowserRouter>
    );

    // Verify distinct subtitles
    expect(screen.getByText('Recent contributions to this campaign')).toBeInTheDocument();
    expect(screen.getByText('Contributions sent from your connected wallet')).toBeInTheDocument();

    // Verify public Activity Feed contains both
    expect(screen.getAllByText('25 XLM').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('100 XLM').length).toBeGreaterThanOrEqual(1);

    // Verify My Transactions sidebar renders the connected user's transaction ID
    expect(screen.getByText('Tx ID: tx1234567890...')).toBeInTheDocument();

    // Verify quick preset buttons
    const preset50Btn = screen.getByRole('button', { name: /50 XLM/i });
    fireEvent.click(preset50Btn);
    const input = screen.getByPlaceholderText('10') as HTMLInputElement;
    expect(input.value).toBe('50');
  });

  test('renders Claim refund button when milestone campaign has failed', () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GABC1234567890',
      balance: '100',
      campaign: {
        creator: 'GXYZ',
        deadline: Math.floor(Date.now() / 1000) - 60,
        goal: 1000,
        status: 'failed',
        phase: 4,
        milestoneCount: 2,
        released: 0,
        token: TESTNET_NATIVE_SAC,
        totalRaised: 200,
      },
      recentDonations: [],
      fetchBalance: vi.fn(),
      fetchCampaignState: vi.fn(),
      addDonationEvent: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <DashboardPage />
      </BrowserRouter>
    );

    expect(screen.getByRole('button', { name: /Claim refund/i })).toBeInTheDocument();
  });

  test('shows public IPFS privacy warning to creator on active milestone campaign', () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GCREATOR',
      balance: '100',
      campaign: {
        creator: 'GCREATOR',
        deadline: Math.floor(Date.now() / 1000) - 60,
        goal: 100,
        status: 'milestones',
        phase: 1,
        milestoneCount: 1,
        released: 0,
        token: TESTNET_NATIVE_SAC,
        totalRaised: 100,
      },
      recentDonations: [],
      fetchBalance: vi.fn(),
      fetchCampaignState: vi.fn(),
      addDonationEvent: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <DashboardPage />
      </BrowserRouter>
    );

    expect(
      screen.getByText(/Files are public on IPFS forever\. Blur personal details first\./i)
    ).toBeInTheDocument();
  });

  test('AI Copilot chat dock is always accessible across routes, gated behind a wallet', () => {
    const connectWallet = vi.fn();
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: '',
      connectWallet,
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <CopilotProvider>
        <BrowserRouter>
          <LandingPage />
          <GlobalCopilotDock />
        </BrowserRouter>
      </CopilotProvider>
    );

    const openBtn = screen.getByRole('button', { name: /Open AI Copilot Chat/i });
    expect(openBtn).toBeInTheDocument();
    fireEvent.click(openBtn);
    const region = screen.getByRole('region', { name: /Campaign copilot/i });
    expect(region).toBeInTheDocument();
    expect(screen.getByLabelText(/Message the copilot/i)).toBeDisabled();
    expect(within(region).queryByText(/When can backers veto a milestone/i)).not.toBeInTheDocument();
    fireEvent.click(within(region).getByRole('button', { name: /Connect wallet/i }));
    expect(connectWallet).toHaveBeenCalledTimes(1);
  });

  test('Connected Copilot sends wallet, campaign context and the current draft, and shows Q&A without a draft card', async () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GCREATOR',
      connectWallet: vi.fn(),
      campaign: { creator: 'GCREATOR', deadline: 1, goal: 100, status: 'active', token: TESTNET_NATIVE_SAC, totalRaised: 20 },
      recentDonations: [{ id: '1', donor: 'GCREATOR', amount: 5, timestamp: '' }],
      globalCampaigns: [{ id: 'CTEST', title: 'Solar', addedAt: 0 }],
      activeContractId: 'CTEST',
    });
    const draft = {
      title: 'Solar Plan',
      description: '',
      goalXlm: 120,
      milestones: [{ title: 'Buy', percent: 100, dueOffsetMinutes: 60, checklist: ['invoice'] }],
    };
    const bodies: any[] = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init: any) => {
      bodies.push(JSON.parse(init.body));
      const data = bodies.length === 1 ? { mode: 'draft', reply: 'Here is a plan.', draft } : { mode: 'qa', reply: 'Vetoes need 33%.' };
      return new Response(JSON.stringify(data), { status: 200 });
    });

    render(
      <CopilotProvider>
        <BrowserRouter>
          <GlobalCopilotDock />
        </BrowserRouter>
      </CopilotProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Open AI Copilot Chat/i }));
    fireEvent.click(screen.getByText(/Soroban event indexing/i));
    expect(await screen.findByText('Solar Plan')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Message the copilot/i), { target: { value: 'How do vetoes work?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send$/i }));
    expect(await screen.findByText('Vetoes need 33%.')).toBeInTheDocument();

    expect(bodies[0].walletAddress).toBe('GCREATOR');
    expect(bodies[0].campaignContext).toMatchObject({ title: 'Solar', contractId: 'CTEST', goalXlm: 100, raisedXlm: 20, myRecentDonationsXlm: 5 });
    expect(bodies[0].currentDraft).toBeUndefined();
    expect(bodies[1].currentDraft).toEqual(draft);
    // Only the first reply carries a draft card.
    expect(screen.getAllByText('Solar Plan')).toHaveLength(1);
    fetchMock.mockRestore();
  });

  test('Dashboard keeps floating Copilot chat open when switching to Launch Builder', () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GCREATOR',
      balance: '100',
      campaign: {
        creator: 'GCREATOR',
        deadline: Math.floor(Date.now() / 1000) + 3600,
        goal: 100,
        status: 'active',
        token: TESTNET_NATIVE_SAC,
        totalRaised: 20,
      },
      recentDonations: [],
      fetchBalance: vi.fn(),
      fetchCampaignState: vi.fn(),
      addDonationEvent: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <CopilotProvider>
        <MemoryRouter initialEntries={['/dashboard']}>
          <DashboardPage />
          <GlobalCopilotDock />
        </MemoryRouter>
      </CopilotProvider>
    );

    const openBtn = screen.getByRole('button', { name: /Open AI Copilot Chat/i });
    fireEvent.click(openBtn);
    expect(screen.getByRole('region', { name: /Campaign copilot/i })).toBeInTheDocument();

    const launchBtn = screen.getByRole('button', { name: /Launch Campaign/i });
    fireEvent.click(launchBtn);

    expect(screen.getByText(/Launch Milestone/i)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Campaign copilot/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Message the copilot/i)).toBeInTheDocument();
  });

  test('xlmToStroops converts decimals exactly and rejects bad inputs', () => {
    expect(xlmToStroops('2.01')).toBe(20_100_000n);
    expect(xlmToStroops('0.0000001')).toBe(1n);
    expect(xlmToStroops(10)).toBe(100_000_000n);
    expect(() => xlmToStroops('1e30')).toThrow();
    expect(() => xlmToStroops('0')).toThrow();
    expect(() => xlmToStroops('-5')).toThrow();
    expect(() => xlmToStroops('1.12345678')).toThrow();
  });

  test('DashboardPage blocks donations and warns on non-native token contracts', () => {
    (UseStellarModule.useStellar as vi.Mock).mockReturnValue({
      pubKey: 'GABC123...',
      balance: '100',
      campaign: {
        creator: 'GXYZ',
        deadline: Math.floor(Date.now() / 1000) + 3600,
        goal: 100,
        status: 'active',
        token: 'CFAKETOKENCONTRACTID',
        totalRaised: 50,
      },
      recentDonations: [],
      fetchBalance: vi.fn(),
      fetchCampaignState: vi.fn(),
      customCampaigns: [],
      globalCampaigns: [],
      activeContractId: 'MOCK_CONTRACT_ID',
    });

    render(
      <BrowserRouter>
        <DashboardPage />
      </BrowserRouter>
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/Unsupported token contract/i);
    expect(screen.getByText('Donations disabled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Donate Now/i })).not.toBeInTheDocument();
  });
});



