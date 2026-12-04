import {
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  type Asset,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import { classifyError, ConfirmationTimeoutError, type KnownContracts } from "./errors.js";
import type { NetworkConfig } from "./network.js";

/** Signs transactions. Wrap a keypair, or a wallet through `xdrSigner`. */
export interface Signer {
  publicKey: string;
  sign(tx: Transaction): Promise<Transaction>;
}

export function keypairSigner(keypair: Keypair): Signer {
  return {
    publicKey: keypair.publicKey(),
    async sign(tx) {
      tx.sign(keypair);
      return tx;
    },
  };
}

/**
 * For wallets that take and return base64 XDR, like Stellar Wallets Kit's
 * `signTransaction`. The callback gets the XDR and the network passphrase and
 * returns the signed XDR.
 */
export function xdrSigner(
  publicKey: string,
  passphrase: string,
  signXdr: (xdr: string, passphrase: string) => Promise<string>,
): Signer {
  return {
    publicKey,
    async sign(tx) {
      const signed = await signXdr(tx.toXDR(), passphrase);
      return TransactionBuilder.fromXDR(signed, passphrase) as Transaction;
    },
  };
}

export interface InvokeResult {
  hash: string;
  ledger: number;
  returnValue: unknown;
}

type ServerLike = Pick<
  rpc.Server,
  "getAccount" | "simulateTransaction" | "sendTransaction" | "pollTransaction"
>;

export interface InvokerOptions {
  /** how many times to poll for the result before giving up, once a second */
  pollAttempts?: number;
  /** seconds the transaction stays valid */
  timeoutSeconds?: number;
  /** how many times to retry when the network says TRY_AGAIN_LATER, default 3 */
  retryAttempts?: number;
}

/**
 * Builds, simulates, signs and sends one contract call. The signer is the
 * transaction source, so any auth the call asks of that same address is
 * covered by the transaction signature. Calls that need some other address to
 * authorize are not handled here.
 */
export class Invoker {
  private readonly pollAttempts: number;
  private readonly timeoutSeconds: number;
  private readonly retryAttempts: number;

  constructor(
    private readonly server: ServerLike,
    private readonly passphrase: string,
    readonly signer: Signer,
    private readonly known: KnownContracts = {},
    options: InvokerOptions = {},
  ) {
    this.pollAttempts = options.pollAttempts ?? 30;
    this.timeoutSeconds = options.timeoutSeconds ?? 60;
    this.retryAttempts = options.retryAttempts ?? 3;
  }

  static forNetwork(
    network: NetworkConfig,
    signer: Signer,
    known: KnownContracts = {},
    options: InvokerOptions = {},
  ): Invoker {
    const server = new rpc.Server(network.rpcUrl, {
      allowHttp: network.rpcUrl.startsWith("http://"),
    });
    return new Invoker(server, network.passphrase, signer, known, options);
  }

  withKnown(known: KnownContracts): Invoker {
    return new Invoker(
      this.server,
      this.passphrase,
      this.signer,
      { ...this.known, ...known },
      {
        pollAttempts: this.pollAttempts,
        timeoutSeconds: this.timeoutSeconds,
        retryAttempts: this.retryAttempts,
      },
    );
  }

  async invoke(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<InvokeResult> {
    return this.invokeOperation(new Contract(contractId).call(method, ...args));
  }

  /** Deploys the Stellar Asset Contract for a classic asset. It fails if one already exists. */
  async deployAssetContract(asset: Asset): Promise<InvokeResult> {
    return this.invokeOperation(Operation.createStellarAssetContract({ asset }));
  }

  /** Sends classic operations in one transaction, nothing to simulate. */
  async submit(...ops: xdr.Operation[]): Promise<InvokeResult> {
    const account = await this.server.getAccount(this.signer.publicKey);
    const builder = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    });
    for (const op of ops) builder.addOperation(op);
    const tx = builder.setTimeout(this.timeoutSeconds).build();
    return this.send(await this.signer.sign(tx));
  }

  /** Simulates, signs and sends a single Soroban operation, for the ones that are not a plain contract call. */
  async invokeOperation(op: xdr.Operation): Promise<InvokeResult> {
    const account = await this.server.getAccount(this.signer.publicKey);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(op)
      .setTimeout(this.timeoutSeconds)
      .build();

    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const typed = classifyError(sim, this.known);
      if (typed) {
        // keep the raw response around for anyone debugging a refusal
        typed.cause = sim;
        throw typed;
      }
      throw new Error(sim.error, { cause: sim });
    }

    const prepared = rpc.assembleTransaction(tx, sim).build();
    return this.send(await this.signer.sign(prepared));
  }

  private async send(signed: Transaction): Promise<InvokeResult> {
    let sent = await this.server.sendTransaction(signed);

    // The network may be temporarily overloaded; retry with backoff
    if (sent.status === "TRY_AGAIN_LATER") {
      let attempts = 0;
      while (sent.status === "TRY_AGAIN_LATER" && attempts < this.retryAttempts) {
        await new Promise((r) => setTimeout(r, 1_000 * Math.pow(2, attempts)));
        attempts++;
        sent = await this.server.sendTransaction(signed);
      }
      if (sent.status === "TRY_AGAIN_LATER") {
        throw new Error(
          `network still busy after ${this.retryAttempts} retries (${sent.hash})`,
        );
      }
    }

    if (sent.status === "ERROR") {
      throw new Error(`the network rejected the transaction (${sent.hash})`);
    }

    let done: Awaited<ReturnType<typeof this.server.pollTransaction>>;
    try {
      done = await this.server.pollTransaction(sent.hash, { attempts: this.pollAttempts });
    } catch (e) {
      // pollTransaction throws when it exhausts attempts without a result
      throw new ConfirmationTimeoutError(sent.hash, this.pollAttempts);
    }

    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`transaction ${sent.hash} ended as ${done.status}`);
    }
    return {
      hash: sent.hash,
      ledger: done.ledger,
      returnValue: done.returnValue ? scValToNative(done.returnValue) : undefined,
    };
  }
}
