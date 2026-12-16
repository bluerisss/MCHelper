import { loadAccounts, type FileAccountStore } from "@gamepilot/accounts";
import type { GamePilotConfig, Logger } from "@gamepilot/core";

/** Builds the account registry, falling back to the single `.env` account. */
export const openAccountStore = (config: GamePilotConfig, gameId: string): FileAccountStore =>
  loadAccounts({
    gameId,
    path: config.accountsFile,
    fallback:
      config.credentials === null
        ? null
        : { username: config.credentials.username, password: config.credentials.password },
  });

export const printAccounts = (store: FileAccountStore, logger: Logger): void => {
  const accounts = store.list();
  if (accounts.length === 0) {
    logger.warn("No accounts configured. Copy accounts.example.json to accounts.json, or set GAMEPILOT_ACCOUNT_* in .env.");
    return;
  }

  const idWidth = Math.max(2, ...accounts.map((account) => account.id.length));
  logger.info(`${accounts.length} account(s) configured:`);
  for (const account of accounts) {
    logger.info(
      `  ${account.id.padEnd(idWidth)}  ${account.enabled ? "enabled " : "disabled"}  ` +
        `${(account.server ?? "-").padEnd(4)}  ${account.label}`,
    );
  }
};
