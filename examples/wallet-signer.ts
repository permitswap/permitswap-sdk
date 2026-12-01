// Sign with a browser wallet instead of a keypair. Any wallet API that takes
// and returns base64 transaction XDR fits, Stellar Wallets Kit is one.
import { Invoker, TESTNET, xdrSigner } from "@permitswap/sdk";

declare const walletKit: {
  signTransaction(
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ): Promise<{ signedTxXdr: string }>;
};

export function connect(address: string): Invoker {
  const signer = xdrSigner(address, TESTNET.passphrase, async (xdr, networkPassphrase) => {
    const { signedTxXdr } = await walletKit.signTransaction(xdr, { networkPassphrase, address });
    return signedTxXdr;
  });
  return Invoker.forNetwork(TESTNET, signer);
}
