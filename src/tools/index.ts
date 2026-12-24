import type { Tool } from "../tool.ts";
import {
  deadLetterDismiss,
  deadLetterGet,
  deadLetterRetry,
  deadLettersList,
  deadLettersRetryAll,
} from "./deadLetters.ts";
import {
  eventsList,
  eventsPurge,
  instanceOverview,
  instanceProjectGet,
  labelersList,
  metricsGet,
  scriptVariablesList,
  settingsList,
  spaceGet,
  spacesList,
} from "./instance.ts";
import { backfillGet, backfillStart, jobControl, jobGet, jobLogs, jobsList } from "./jobs.ts";
import {
  lexiconDelete,
  lexiconGet,
  lexiconPut,
  lexiconsList,
  networkLexiconAdd,
  networkLexiconRemove,
  networkLexiconsList,
} from "./lexicons.ts";
import {
  pluginInstall,
  pluginReload,
  pluginRemove,
  pluginsAvailable,
  pluginsList,
} from "./plugins.ts";
import { collectionDelete, recordDelete, recordsList } from "./records.ts";
import { scriptDelete, scriptGet, scriptLanguages, scriptPut, scriptsList } from "./scripts.ts";

/** Every HappyView tool, reads first. Which are offered depends on the tiers a server allows. */
export const HAPPYVIEW_TOOLS: readonly Tool[] = [
  instanceOverview,
  instanceProjectGet,
  lexiconsList,
  lexiconGet,
  networkLexiconsList,
  recordsList,
  scriptsList,
  scriptGet,
  scriptLanguages,
  scriptVariablesList,
  pluginsList,
  pluginsAvailable,
  jobsList,
  jobGet,
  jobLogs,
  backfillGet,
  deadLettersList,
  deadLetterGet,
  eventsList,
  metricsGet,
  spacesList,
  spaceGet,
  settingsList,
  labelersList,
  lexiconPut,
  networkLexiconAdd,
  scriptPut,
  pluginReload,
  backfillStart,
  jobControl,
  deadLetterRetry,
  deadLettersRetryAll,
  lexiconDelete,
  networkLexiconRemove,
  recordDelete,
  collectionDelete,
  scriptDelete,
  pluginInstall,
  pluginRemove,
  deadLetterDismiss,
  eventsPurge,
];
