/**
 * How many wallets one account holds: enough for anyone's own, few enough
 * that an account is not a farm of addresses.
 */
export const MAX_WALLETS = 10;

/**
 * Only the main wallet of an account signs in to it. The others prove their
 * history, nothing more: a stolen one does not open the account.
 */
export const NOT_MAIN_WALLET =
  'This wallet is linked to an account, but it is not its main wallet. Sign in with the main wallet.';

export const walletLimitMessage = () =>
  `An account can have up to ${MAX_WALLETS} wallets`;
