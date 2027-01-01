/** Wiring: adapters into use cases. Only apps/* do this (ADR 0001). */
import {
  claudeIntentChecker,
  mockFxProvider,
  nodeKeyHasher,
  nodeKeyMinter,
  nodeOAuthRandom,
  postgresOAuthStore,
  postgresAccountStore,
  postgresAdminStore,
  postgresAgentKeyStore,
  postgresClaudeMeter,
  postgresSandboxStore,
  postgresAgentDirectory,
  postgresIntentStore,
  postgresKeyRequestCounter,
  postgresRequestLog,
  postgresPersonDirectory,
  postgresWorkspaceStore,
  postgresExpiryStore,
  postgresMemberDirectory,
  postgresMemberStore,
  supabaseTokenVerifier,
  postgresReceiptStore,
  systemTimer,
  type Database,
  postgresInvitationAcceptor,
  postgresTeamStore,
  postgresRulesStore,
  postgresApprovalsStore,
  postgresPaymentsStore,
  postgresBillingStore,
  postgresConsoleStore,
  postgresDevelopersStore,
  postgresDocumentsStore,
  postgresPublicKeyRequests,
  postgresBalancesStore,
  postgresNoticesStore,
  postgresPayeesStore,
  postgresSupplierRunnerStore,
  postgresSuppliersStore,
  postgresRepeatingRunnerStore,
  postgresRepeatingStore,
  postgresWebhookOutbox,
  postgresWebhooksStore,
  aesGcmSealer,
  dnsAddressGuard,
  fetchWebhookSender,
  nodeWebhookCrypto,
  randomInvitationTokens,
  claudePaperReader,
  nodeBytesHasher,
  postgresPaperReadOutbox,
  supabaseFileFetcher,
} from "@ase/adapters";
import {
  acceptInvitation,
  changeMember,
  invite,
  listInvitations,
  listMembers,
  getLadder,
  putLadder,
  listMandates,
  putMandate,
  removeMember,
  revokeInvitation,
  adminConsole,
  agentKeys,
  answerPayment,
  listApprovals,
  getPayment,
  listPayments,
  summarisePayments,
  preparePayment,
  listWorkspacePayees,
  addBranch,
  addSupplier,
  approveSupplier,
  cancelBill,
  closeBranch,
  listBills,
  listBranches,
  listRegulars,
  listSuppliers,
  payBillAgain,
  recordBill,
  recordRegularFigure,
  stopSupplier,
  answerRepeating,
  changeRepeating,
  passRepeatingDate,
  getRepeating,
  listRepeating,
  pauseRepeating,
  resumeRepeating,
  runRepeating,
  runSuppliers,
  setUpRegular,
  stopRegular,
  setDateAmount,
  setUpRepeating,
  stopRepeating,
  getWorkspaceInvoice,
  getWorkspacePlan,
  PUBLIC_REQUEST_SCOPES,
  finishUpload,
  listDocuments,
  reviewDocument,
  startUpload,
  startConsoleSession,
  openConsole,
  endConsoleSession,
  consoleOverview,
  consoleWorkspaces,
  consoleWorkspace,
  setConsoleAudience,
  consoleKeyRequests,
  decideConsoleKeyRequest,
  consolePlans,
  consolePaymentCounts,
  consolePayments,
  openConsolePayment,
  setConsolePlan,
  consoleApiRequests,
  consoleActions,
  askForKey,
  askFromPublicPage,
  listKeyRequests,
  listKeys,
  makeKey,
  revokeKey,
  listAgents,
  disconnectAgent,
  rotateKey,
  listBalances,
  listNotices,
  listWorkspaceInvoices,
  markNoticesRead,
  getNoticePreferences,
  setNoticePreferences,
  typeBalance,
  addWorkspacePayee,
  changeWorkspacePayee,
  verifyIntentReceipt,
  authenticateAgent,
  dailyLimitFrom,
  getAccount,
  keyRequestRate,
  completeOnboarding,
  getMe,
  getWorkspace,
  listActivity,
  pauseWorkspace,
  refillSandbox,
  resumeWorkspace,
  updateWorkspace,
  type RequestLog,
  requestAccess,
  sandboxAccess,
  type AdminConsole,
  type IdentityVerifier,
  authenticateMember,
  expireHeldIntents,
  getIntentDetail,
  listInbox,
  memberAction,
  relockFxQuote,
  type ExpiryReport,
  type RunnerReport,
  type MemberStore,
  type TokenVerifier,
  getBudget,
  getIntentCard,
  getSpendIntent,
  listAgentPayees,
  noMerchantCheckouts,
  payCheckout,
  submitSpendIntent,
  type MerchantCheckout,
  type Clock,
  type Member,
  type AccountNameCheck,
  type ExecutionDeps,
  type FxProvider,
  type IntentChecker,
  type VerifyDeps,
  addWebhookEndpoint,
  deliverWebhooks,
  disableWebhookEndpoint,
  listWebhookDeliveries,
  listWebhookEndpoints,
  type AddressGuard,
  type DeliveryReport,
  type SecretSealer,
  type WebhookSender,
  readPapers,
  type FileFetcher,
  type PaperReadReport,
  type PaperReader,
  previewSpend,
  approveConsent,
  authorize,
  consentView,
  denyConsent,
  registerClient,
  token,
} from "@ase/application";
import { IntentId, instant, type FxUnavailableReason } from "@ase/domain";
import { receiptKeyring, sha256Hex, workerDeps } from "@ase/worker/wiring";

/** Agents connect with OAuth (ADR 0019 (a), unit 60). */
export interface OAuthRouteDeps {
  readonly register: ReturnType<typeof registerClient>;
  readonly authorize: ReturnType<typeof authorize>;
  readonly view: ReturnType<typeof consentView>;
  readonly approve: ReturnType<typeof approveConsent>;
  readonly deny: ReturnType<typeof denyConsent>;
  readonly token: ReturnType<typeof token>;
  /** The web app, where /oauth/consent lives. */
  readonly appUrl: string;
}

/** A person's own workspace (ADR 0018, 4.2). */
export interface WorkspaceDeps {
  readonly me: ReturnType<typeof getMe>;
  readonly get: ReturnType<typeof getWorkspace>;
  readonly update: ReturnType<typeof updateWorkspace>;
  readonly onboard: ReturnType<typeof completeOnboarding>;
  readonly pause: ReturnType<typeof pauseWorkspace>;
  readonly resume: ReturnType<typeof resumeWorkspace>;
  readonly refill: ReturnType<typeof refillSandbox>;
  readonly activity: ReturnType<typeof listActivity>;
}

export interface ApiDeps {
  readonly authenticate: ReturnType<typeof authenticateAgent>;
  readonly submit: ReturnType<typeof submitSpendIntent>;
  readonly getIntent: ReturnType<typeof getSpendIntent>;
  /** Webhooks, card authorisation and the worker tick run on these. */
  readonly execution: ExecutionDeps;
  readonly sha256Hex: (text: string) => string;
  /** Receipts and the public keys that verify them (ADR 0011). */
  readonly receipts: VerifyDeps;
  /** ADR 0012: what an agent can see and do beyond asking. */
  readonly getBudget: ReturnType<typeof getBudget>;
  readonly listPayees: ReturnType<typeof listAgentPayees>;
  readonly getCard: ReturnType<typeof getIntentCard>;
  readonly payCheckout: ReturnType<typeof payCheckout>;
  /** ADR 0013: what a person can see and do. */
  readonly member: MemberDeps;
  /** ADR 0014 and 0015: asking for a sandbox, the admin console, agent keys. */
  readonly platform: PlatformDeps;
  readonly workspace: WorkspaceDeps;
  readonly team: TeamDeps;
  readonly rules: RulesDeps;
  readonly approvals: ApprovalsDeps;
  readonly payments: PaymentsDeps;
  readonly payees: PayeesDeps;
  /** Branches, suppliers and bills (ADR 0021). */
  readonly suppliers: SuppliersRouteDeps;
  /** Repeating payments (migration 0042). */
  readonly repeating: RepeatingRouteDeps;
  readonly notices: NoticesDeps;
  /** Typed balances for runway (unit 45). */
  readonly balances: BalancesDeps;
  readonly billing: BillingDeps;
  readonly developers: DevelopersRouteDeps;
  readonly documents: DocumentsDeps;
  /** Webhooks to agents (Q2 a; unit 29). */
  readonly webhooks: WebhooksDeps;
  /**
   * Reading uploaded papers in the worker tick (unit 30). Null without
   * ANTHROPIC_API_KEY or SUPABASE_SECRET_KEY: papers wait, unread.
   */
  readonly papers: { readonly read: ((deadlineMs: number) => Promise<PaperReadReport>) | null };
  /** The console API (ADR 0018, 4.10): operators only. */
  readonly console: ConsoleDeps;
  /** Agents connect with OAuth (ADR 0019 (a), unit 60). */
  readonly oauth: OAuthRouteDeps;
  /** A key's requests a minute (ADR 0018, 4.1). None: not counted. */
  readonly keyRate?: ReturnType<typeof keyRequestRate>;
  /** The API request log (ADR 0018, section 5). None: nothing is logged. */
  readonly requestLog?: RequestLog;
}

export interface ApprovalsDeps {
  readonly list: ReturnType<typeof listApprovals>;
  readonly answer: ReturnType<typeof answerPayment>;
  readonly clock: Clock;
}

export interface PaymentsDeps {
  readonly list: ReturnType<typeof listPayments>;
  /** The payments desk: a person prepares a payment (ADR 0018, 4.5). */
  readonly prepare: ReturnType<typeof preparePayment>;
  readonly get: ReturnType<typeof getPayment>;
  /** The homes' figures (unit 38). */
  readonly summary: ReturnType<typeof summarisePayments>;
  readonly verify: (member: Member, intentId: string) => ReturnType<typeof verifyIntentReceipt>;
}

export interface BalancesDeps {
  readonly list: ReturnType<typeof listBalances>;
  readonly type: ReturnType<typeof typeBalance>;
}

export interface NoticesDeps {
  readonly list: ReturnType<typeof listNotices>;
  readonly markRead: ReturnType<typeof markNoticesRead>;
  readonly preferences: ReturnType<typeof getNoticePreferences>;
  readonly setPreferences: ReturnType<typeof setNoticePreferences>;
}

export interface BillingDeps {
  readonly plan: ReturnType<typeof getWorkspacePlan>;
  readonly invoices: ReturnType<typeof listWorkspaceInvoices>;
  readonly invoice: ReturnType<typeof getWorkspaceInvoice>;
}

export interface DevelopersRouteDeps {
  readonly keys: ReturnType<typeof listKeys>;
  readonly ask: ReturnType<typeof askForKey>;
  readonly requests: ReturnType<typeof listKeyRequests>;
  readonly make: ReturnType<typeof makeKey>;
  readonly rotate: ReturnType<typeof rotateKey>;
  readonly revoke: ReturnType<typeof revokeKey>;
  readonly agents: ReturnType<typeof listAgents>;
  readonly disconnect: ReturnType<typeof disconnectAgent>;
  readonly askPublic: ReturnType<typeof askFromPublicPage>;
}

export interface ConsoleDeps {
  readonly start: ReturnType<typeof startConsoleSession>;
  readonly open: ReturnType<typeof openConsole>;
  readonly end: ReturnType<typeof endConsoleSession>;
  readonly overview: ReturnType<typeof consoleOverview>;
  readonly workspaces: ReturnType<typeof consoleWorkspaces>;
  readonly workspace: ReturnType<typeof consoleWorkspace>;
  readonly setAudience: ReturnType<typeof setConsoleAudience>;
  readonly keyRequests: ReturnType<typeof consoleKeyRequests>;
  readonly decide: ReturnType<typeof decideConsoleKeyRequest>;
  readonly plans: ReturnType<typeof consolePlans>;
  readonly setPlan: ReturnType<typeof setConsolePlan>;
  readonly apiRequests: ReturnType<typeof consoleApiRequests>;
  readonly actions: ReturnType<typeof consoleActions>;
  readonly paymentCounts: ReturnType<typeof consolePaymentCounts>;
  readonly payments: ReturnType<typeof consolePayments>;
  readonly openPayment: ReturnType<typeof openConsolePayment>;
}

export interface WebhooksDeps {
  readonly list: ReturnType<typeof listWebhookEndpoints>;
  readonly add: ReturnType<typeof addWebhookEndpoint>;
  readonly disable: ReturnType<typeof disableWebhookEndpoint>;
  readonly deliveries: ReturnType<typeof listWebhookDeliveries>;
  /** One round of sending; null when no sealing key is set (nothing to open secrets with). */
  readonly deliver: (() => Promise<DeliveryReport>) | null;
}

export interface DocumentsDeps {
  readonly start: ReturnType<typeof startUpload>;
  readonly finish: ReturnType<typeof finishUpload>;
  readonly list: ReturnType<typeof listDocuments>;
  readonly review: ReturnType<typeof reviewDocument>;
  /** The Supabase project's address, where the browser puts files. */
  readonly storageUrl: string;
}

export interface RepeatingRouteDeps {
  readonly list: ReturnType<typeof listRepeating>;
  readonly get: ReturnType<typeof getRepeating>;
  readonly setUp: ReturnType<typeof setUpRepeating>;
  readonly change: ReturnType<typeof changeRepeating>;
  readonly answer: ReturnType<typeof answerRepeating>;
  readonly setDateAmount: ReturnType<typeof setDateAmount>;
  readonly pause: ReturnType<typeof pauseRepeating>;
  readonly resume: ReturnType<typeof resumeRepeating>;
  readonly stop: ReturnType<typeof stopRepeating>;
  readonly passLimit: ReturnType<typeof passRepeatingDate>;
  /** The worker tick's part: remind, pay and settle each date (migration 0043). */
  readonly run: () => Promise<RunnerReport>;
}

export interface SuppliersRouteDeps {
  readonly branches: ReturnType<typeof listBranches>;
  readonly addBranch: ReturnType<typeof addBranch>;
  readonly closeBranch: ReturnType<typeof closeBranch>;
  readonly list: ReturnType<typeof listSuppliers>;
  readonly add: ReturnType<typeof addSupplier>;
  readonly approve: ReturnType<typeof approveSupplier>;
  readonly stop: ReturnType<typeof stopSupplier>;
  readonly bills: ReturnType<typeof listBills>;
  readonly recordBill: ReturnType<typeof recordBill>;
  readonly cancelBill: ReturnType<typeof cancelBill>;
  readonly payAgain: ReturnType<typeof payBillAgain>;
  readonly regulars: ReturnType<typeof listRegulars>;
  readonly setUpRegular: ReturnType<typeof setUpRegular>;
  readonly stopRegular: ReturnType<typeof stopRegular>;
  readonly regularFigure: ReturnType<typeof recordRegularFigure>;
  /** The supplier agent's turn, on the worker tick. */
  readonly run: ReturnType<typeof runSuppliers>;
}

export interface PayeesDeps {
  readonly list: ReturnType<typeof listWorkspacePayees>;
  readonly add: ReturnType<typeof addWorkspacePayee>;
  readonly change: ReturnType<typeof changeWorkspacePayee>;
}

export interface RulesDeps {
  readonly ladder: ReturnType<typeof getLadder>;
  readonly putLadder: ReturnType<typeof putLadder>;
  readonly mandates: ReturnType<typeof listMandates>;
  readonly putMandate: ReturnType<typeof putMandate>;
}

export interface TeamDeps {
  readonly members: ReturnType<typeof listMembers>;
  readonly change: ReturnType<typeof changeMember>;
  readonly remove: ReturnType<typeof removeMember>;
  readonly invitations: ReturnType<typeof listInvitations>;
  readonly invite: ReturnType<typeof invite>;
  readonly revoke: ReturnType<typeof revokeInvitation>;
  readonly accept: ReturnType<typeof acceptInvitation>;
  /** Where the web app is, for invitation links (WEB_APP_URL). */
  readonly appUrl: string;
}

export interface PlatformDeps {
  readonly identities: IdentityVerifier;
  readonly account: ReturnType<typeof getAccount>;
  readonly requestAccess: ReturnType<typeof requestAccess>;
  readonly admin: AdminConsole;
  readonly keys: ReturnType<typeof agentKeys>;
  /** Rule 13: a paused or removed sandbox's agents are refused. */
  readonly sandboxAccess: ReturnType<typeof sandboxAccess>;
}

export interface MemberDeps {
  readonly authenticate: ReturnType<typeof authenticateMember>;
  readonly inbox: ReturnType<typeof listInbox>;
  readonly detail: ReturnType<typeof getIntentDetail>;
  readonly action: ReturnType<typeof memberAction>;
  /** Read by agents too: why an intent ended without paying. */
  readonly store: MemberStore;
  /** Held intents older than 24 hours expire (ADR 0013, 2.6). */
  readonly expireHeld: () => Promise<ExpiryReport>;
}

type SignIn = TokenVerifier & IdentityVerifier;

/** Refuses every token: no sign-in is configured. */
const noSignIn: SignIn = {
  verify: () => Promise.resolve(null),
  identify: () => Promise.resolve(null),
};

/**
 * The sign-in checker from the environment (ADR 0013, 2.2): SUPABASE_URL,
 * and SUPABASE_JWT_SECRET only if the project still signs with the shared
 * secret. Without SUPABASE_URL nobody can sign in.
 */
export function tokenVerifierFromEnv(env: Readonly<Record<string, string | undefined>>): SignIn {
  const url = env["SUPABASE_URL"] ?? "";
  if (url === "") return noSignIn;
  const secret = env["SUPABASE_JWT_SECRET"] ?? "";
  return supabaseTokenVerifier({
    projectUrl: url,
    ...(secret === "" ? {} : { jwtSecret: secret }),
  });
}

export const systemClock: Clock = { now: () => instant(Date.now()) };

export interface BuildOptions {
  readonly clock?: Clock;
  /** Defaults to Claude with no key, which fails closed: every check is review. */
  readonly checker?: IntentChecker;
  /** Defaults to the mock at N1,600.00 per dollar (ADR 0008, A2). */
  readonly fx?: FxProvider;
  /** Defaults to the worker's wiring: the same rails, so a webhook finds its provider. */
  readonly execution?: ExecutionDeps;
  /** For the worker wiring: the Monnify sandbox keys, if any. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** With a custom execution, the receipts to serve; defaults to Postgres and the env keys. */
  readonly receipts?: VerifyDeps;
  /** Merchants with a registered agent checkout; none unless the demo wires mock Vercel. */
  readonly merchants?: MerchantCheckout;
  /** Checks people's sign-in tokens; defaults to tokenVerifierFromEnv(env). */
  readonly tokens?: TokenVerifier & Partial<IdentityVerifier>;
  /** Webhook sending, for tests: defaults to DNS, fetch and WEBHOOK_SECRET_KEY. */
  readonly webhooks?: {
    readonly guard?: AddressGuard;
    readonly sender?: WebhookSender;
    readonly sealer?: SecretSealer | null;
  };
  /** Paper reading, for tests: defaults to Claude and Supabase Storage from env. */
  readonly papers?: {
    readonly reader?: PaperReader;
    readonly files?: FileFetcher;
  };
}

/** One JSON line per card with no usable rate; no request content (ADR 0008, 2.4). */
export const logFxUnavailable = (reason: FxUnavailableReason): void => {
  console.error(JSON.stringify({ event: "fx_rate_failed", reason }));
};

export function buildDeps(db: Database, options: BuildOptions = {}): ApiDeps {
  const clock = options.clock ?? systemClock;
  const checker = options.checker ?? claudeIntentChecker({ apiKey: null });
  const fx = options.fx ?? mockFxProvider({ now: () => clock.now() });
  const store = postgresIntentStore(db);
  const env = options.env ?? {};
  // One keyring for sealing and serving: the worker wiring holds both.
  const wired = options.execution === undefined ? workerDeps(db, systemTimer, clock, env) : null;
  const execution: ExecutionDeps = options.execution ?? (wired as ExecutionDeps);
  const receipts: VerifyDeps = options.receipts ??
    wired?.verify ?? {
      receipts: postgresReceiptStore(db),
      keys: receiptKeyring(env).keys,
      sha256Hex,
    };
  const members = postgresMemberStore(db);
  const signIn = options.tokens ?? tokenVerifierFromEnv(env);
  const identities: IdentityVerifier = {
    identify:
      signIn.identify?.bind(signIn) ??
      (async (token) => {
        const userId = await signIn.verify(token);
        return userId === null ? null : { userId, email: null };
      }),
  };
  const directory = postgresMemberDirectory(db);
  const accounts = postgresAccountStore(db);
  const sandboxes = postgresSandboxStore(db);
  const platform: PlatformDeps = {
    identities,
    account: getAccount({ accounts, directory, clock }),
    requestAccess: requestAccess({ accounts, directory, clock }),
    admin: adminConsole({ accounts, admin: postgresAdminStore(db), minter: nodeKeyMinter, clock }),
    keys: agentKeys({ keys: postgresAgentKeyStore(db), minter: nodeKeyMinter }),
    sandboxAccess: sandboxAccess({ sandboxes, clock }),
  };
  const relock = relockFxQuote({
    store,
    clock,
    fx,
    timer: systemTimer,
    onFxUnavailable: logFxUnavailable,
  });
  const member: MemberDeps = {
    authenticate: authenticateMember({ verifier: signIn, directory }),
    inbox: listInbox(members),
    detail: getIntentDetail({ members, execution: execution.store }),
    action: memberAction(members),
    store: members,
    expireHeld: () => expireHeldIntents({ store: postgresExpiryStore(db), clock })(),
  };
  // One engine for agents and the payments desk (ADR 0018, 4.5).
  const submit = submitSpendIntent({
    store,
    clock,
    checker,
    hasher: nodeKeyHasher,
    timer: systemTimer,
    fx,
    onFxUnavailable: logFxUnavailable,
    meter: postgresClaudeMeter(db),
    dailyLimit: dailyLimitFrom(sandboxes),
  });
  return {
    authenticate: authenticateAgent(postgresAgentDirectory(db), nodeKeyHasher),
    submit,
    getIntent: getSpendIntent(store, clock),
    execution,
    sha256Hex,
    receipts,
    getBudget: getBudget(store, clock),
    listPayees: listAgentPayees(store, clock),
    getCard: getIntentCard(execution.store),
    payCheckout: payCheckout({
      intents: store,
      execution: execution.store,
      rails: execution.rails,
      merchants: options.merchants ?? noMerchantCheckouts,
    }),
    member,
    platform,
    workspace: workspaceDeps(db, clock),
    team: teamDeps(db, env),
    rules: rulesDeps(db, clock),
    approvals: (() => {
      const approvals = postgresApprovalsStore(db);
      return {
        list: listApprovals({ store: approvals, clock }),
        answer: answerPayment({ store: approvals, clock, relock: (ws, id) => relock(ws, id) }),
        clock,
      };
    })(),
    payments: (() => {
      const payments = postgresPaymentsStore(db);
      return {
        list: listPayments(payments),
        summary: summarisePayments(payments, clock),
        prepare: preparePayment({ payments, submit }),
        get: getPayment({
          payments,
          members,
          execution: execution.store,
          receiptOf: (ws, id) => receipts.receipts.receiptOf(ws, id),
        }),
        verify: (m: Member, id: string) =>
          verifyIntentReceipt(receipts, m.workspaceId, IntentId(id)),
      };
    })(),
    payees: (() => {
      const store = postgresPayeesStore(db);
      // The bank's name check: the first transfer provider the worker uses.
      const nameCheck: AccountNameCheck = {
        resolve: async (bankCode, accountNumber) => {
          const provider = execution.rails.transfers[0];
          if (provider === undefined) throw new Error("no transfer provider for name checks");
          return provider.resolveAccount(bankCode, accountNumber);
        },
      };
      return {
        list: listWorkspacePayees({ store, clock }),
        add: addWorkspacePayee({ store, clock, nameCheck }),
        change: changeWorkspacePayee({ store, clock, nameCheck }),
      };
    })(),
    suppliers: (() => {
      const s = { store: postgresSuppliersStore(db), clock };
      return {
        branches: listBranches(s),
        addBranch: addBranch(s),
        closeBranch: closeBranch(s),
        list: listSuppliers(s),
        add: addSupplier(s),
        approve: approveSupplier(s),
        stop: stopSupplier(s),
        bills: listBills(s),
        recordBill: recordBill(s),
        cancelBill: cancelBill(s),
        payAgain: payBillAgain(s),
        regulars: listRegulars(s),
        setUpRegular: setUpRegular(s),
        stopRegular: stopRegular(s),
        regularFigure: recordRegularFigure(s),
        run: runSuppliers({
          store: postgresSupplierRunnerStore(db),
          clock,
          submit,
          hasher: nodeKeyHasher,
          preview: previewSpend({ store }),
          onError: (where, error) =>
            console.error(
              JSON.stringify({
                event: "supplier_bill_failed",
                ...where,
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
        }),
      };
    })(),
    balances: (() => {
      const store = postgresBalancesStore(db);
      return { list: listBalances(store, clock), type: typeBalance(store, clock) };
    })(),
    repeating: (() => {
      const r = { store: postgresRepeatingStore(db), clock };
      return {
        list: listRepeating(r),
        get: getRepeating(r),
        setUp: setUpRepeating(r),
        change: changeRepeating(r),
        answer: answerRepeating(r),
        setDateAmount: setDateAmount(r),
        pause: pauseRepeating(r),
        resume: resumeRepeating(r),
        stop: stopRepeating(r),
        passLimit: passRepeatingDate(r),
        run: runRepeating({
          store: postgresRepeatingRunnerStore(db),
          clock,
          submit,
          hasher: nodeKeyHasher,
          preview: previewSpend({ store }),
          onError: (repeatingId, error) =>
            console.error(
              JSON.stringify({
                event: "repeating_failed",
                repeatingId,
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
        }),
      };
    })(),
    notices: (() => {
      const store = postgresNoticesStore(db);
      return {
        list: listNotices(store),
        markRead: markNoticesRead(store),
        preferences: getNoticePreferences(store),
        setPreferences: setNoticePreferences(store),
      };
    })(),
    billing: (() => {
      const store = postgresBillingStore(db);
      return {
        plan: getWorkspacePlan(store),
        invoices: listWorkspaceInvoices(store),
        invoice: getWorkspaceInvoice(store),
      };
    })(),
    developers: (() => {
      const store = postgresDevelopersStore(db);
      return {
        keys: listKeys(store),
        ask: askForKey(store),
        requests: listKeyRequests(store),
        make: makeKey({ store, minter: nodeKeyMinter }),
        rotate: rotateKey({ store, minter: nodeKeyMinter }),
        revoke: revokeKey(store),
        agents: listAgents(store),
        disconnect: disconnectAgent(store),
        askPublic: askFromPublicPage(postgresPublicKeyRequests(db, PUBLIC_REQUEST_SCOPES)),
      };
    })(),
    documents: (() => {
      const store = postgresDocumentsStore(db);
      return {
        start: startUpload(store),
        finish: finishUpload(store),
        list: listDocuments(store),
        review: reviewDocument(store),
        storageUrl: storageUrl(env),
      };
    })(),
    webhooks: (() => {
      const store = postgresWebhooksStore(db);
      const guard = options.webhooks?.guard ?? dnsAddressGuard();
      const sealer =
        options.webhooks?.sealer === undefined
          ? aesGcmSealer(env["WEBHOOK_SECRET_KEY"])
          : options.webhooks.sealer;
      const sender = options.webhooks?.sender ?? fetchWebhookSender();
      return {
        list: listWebhookEndpoints(store),
        add: addWebhookEndpoint({ store, sealer, crypto: nodeWebhookCrypto, guard }),
        disable: disableWebhookEndpoint(store),
        deliveries: listWebhookDeliveries(store),
        deliver:
          sealer === null
            ? null
            : () =>
                deliverWebhooks({
                  outbox: postgresWebhookOutbox(db),
                  sender,
                  sealer,
                  crypto: nodeWebhookCrypto,
                  guard,
                  clock,
                }),
      };
    })(),
    papers: (() => {
      const apiKey = env["ANTHROPIC_API_KEY"] ?? "";
      const secretKey = env["SUPABASE_SECRET_KEY"] ?? "";
      const reader =
        options.papers?.reader ?? (apiKey === "" ? null : claudePaperReader({ apiKey }));
      const files =
        options.papers?.files ??
        (secretKey === "" ? null : supabaseFileFetcher({ url: storageUrl(env), secretKey }));
      if (reader === null || files === null) return { read: null };
      const deps = {
        outbox: postgresPaperReadOutbox(db),
        files,
        reader,
        hasher: nodeBytesHasher,
        clock,
      };
      return { read: (deadlineMs: number) => readPapers(deps, deadlineMs) };
    })(),
    oauth: (() => {
      const deps = {
        store: postgresOAuthStore(db),
        random: nodeOAuthRandom,
        hasher: nodeKeyHasher,
      };
      const raw = env["WEB_APP_URL"];
      return {
        register: registerClient(deps),
        authorize: authorize(deps),
        view: consentView(deps),
        approve: approveConsent(deps),
        deny: denyConsent(deps),
        token: token(deps),
        appUrl: (raw === undefined || raw === "" ? DEFAULT_APP_URL : raw).replace(/\/+$/, ""),
      };
    })(),
    console: (() => {
      const store = postgresConsoleStore(db);
      return {
        start: startConsoleSession(store),
        open: openConsole(store),
        end: endConsoleSession(store),
        overview: consoleOverview({ store, clock }),
        workspaces: consoleWorkspaces(store),
        workspace: consoleWorkspace(store),
        setAudience: setConsoleAudience(store),
        keyRequests: consoleKeyRequests(store),
        decide: decideConsoleKeyRequest(store),
        plans: consolePlans(store),
        setPlan: setConsolePlan(store),
        apiRequests: consoleApiRequests(store),
        actions: consoleActions(store),
        paymentCounts: consolePaymentCounts({ store, clock }),
        payments: consolePayments(store),
        openPayment: openConsolePayment(store),
      };
    })(),
    keyRate: keyRequestRate({
      counter: postgresKeyRequestCounter(db),
      clock,
      onError: (error) =>
        console.error(JSON.stringify({ event: "key_rate_failed", error: String(error) })),
    }),
    requestLog: postgresRequestLog(db),
  };
}

function workspaceDeps(db: Database, clock: Clock): WorkspaceDeps {
  const store = postgresWorkspaceStore(db);
  return {
    me: getMe({ people: postgresPersonDirectory(db) }),
    get: getWorkspace({ store, clock }),
    update: updateWorkspace({ store, clock }),
    onboard: completeOnboarding({ store, clock }),
    pause: pauseWorkspace({ store, clock }),
    resume: resumeWorkspace({ store, clock }),
    refill: refillSandbox({ store }),
    activity: listActivity({ store }),
  };
}

function rulesDeps(db: Database, clock: Clock): RulesDeps {
  const store = postgresRulesStore(db);
  return {
    ladder: getLadder({ store }),
    putLadder: putLadder({ store }),
    mandates: listMandates({ store }),
    putMandate: putMandate({ store, clock }),
  };
}

/** Supabase's local address, when SUPABASE_URL is unset (assumption, unit 27). */
const DEFAULT_SUPABASE_URL = "http://127.0.0.1:54321";

const storageUrl = (env: Readonly<Record<string, string | undefined>>): string => {
  const raw = env["SUPABASE_URL"];
  return (raw === undefined || raw === "" ? DEFAULT_SUPABASE_URL : raw).replace(/\/+$/, "");
};

/** The web app's address. Local development's when WEB_APP_URL is unset. */
const DEFAULT_APP_URL = "http://localhost:3000";

function teamDeps(db: Database, env: Readonly<Record<string, string | undefined>>): TeamDeps {
  const store = postgresTeamStore(db);
  const raw = env["WEB_APP_URL"];
  return {
    members: listMembers({ store }),
    change: changeMember({ store }),
    remove: removeMember({ store }),
    invitations: listInvitations({ store }),
    invite: invite({ store, tokens: randomInvitationTokens }),
    revoke: revokeInvitation({ store }),
    accept: acceptInvitation({
      people: postgresPersonDirectory(db),
      acceptor: postgresInvitationAcceptor(db),
    }),
    appUrl: (raw === undefined || raw === "" ? DEFAULT_APP_URL : raw).replace(/\/+$/, ""),
  };
}
