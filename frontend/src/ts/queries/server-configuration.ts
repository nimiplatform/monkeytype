import type { Configuration } from "@monkeytype/schemas/configuration";
import { queryOptions } from "@tanstack/solid-query";
import { baseKey } from "./utils/keys";
import Ape from "../ape";
import { isNimiRuntimeBuild } from "../nimi/asset-url";

const NIMI_OFFLINE_SERVER_CONFIGURATION: Configuration = {
  maintenance: false,
  dev: { responseSlowdownMs: 0 },
  quotes: {
    reporting: { enabled: false, maxReports: 0, contentReportLimit: 0 },
    submissionsEnabled: false,
    maxFavorites: 0,
  },
  results: {
    savingEnabled: false,
    objectHashCheckEnabled: false,
    filterPresets: { enabled: false, maxPresetsPerUser: 0 },
    limits: { regularUser: 0, premiumUser: 0 },
    maxBatchSize: 0,
    savedEventLog: { enabled: false, required: false, minWpm: 0, keys: [] },
  },
  users: {
    signUp: false,
    lastHashesCheck: { enabled: false, maxHashes: 0 },
    autoBan: { enabled: false, maxCount: 0, maxHours: 0 },
    profiles: { enabled: false },
    discordIntegration: { enabled: false },
    xp: {
      enabled: false,
      funboxBonus: 0,
      gainMultiplier: 0,
      maxDailyBonus: 0,
      minDailyBonus: 0,
      streak: { enabled: false, maxStreakDays: 0, maxStreakMultiplier: 0 },
    },
    inbox: { enabled: false, maxMail: 0 },
    premium: { enabled: false },
  },
  admin: { endpointsEnabled: false },
  apeKeys: {
    endpointsEnabled: false,
    acceptKeys: false,
    maxKeysPerUser: 0,
    apeKeyBytes: 0,
    apeKeySaltRounds: 0,
  },
  rateLimiting: {
    badAuthentication: { enabled: false, penalty: 0, flaggedStatusCodes: [] },
  },
  dailyLeaderboards: {
    enabled: false,
    leaderboardExpirationTimeInDays: 1,
    maxResults: 0,
    validModeRules: [],
    scheduleRewardsModeRules: [],
    topResultsToAnnounce: 1,
    xpRewardBrackets: [],
  },
  leaderboards: {
    minTimeTyping: 0,
    weeklyXp: {
      enabled: false,
      expirationTimeInDays: 7,
      xpRewardBrackets: [],
    },
  },
  connections: { enabled: false, maxPerUser: 0 },
};

const queryKeys = {
  root: () => baseKey("serverConfiguration"),
};

//only refetch once on site load
const staleTime = Infinity;

// oxlint-disable-next-line typescript/explicit-function-return-type
export const getServerConfigurationQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.root(),
    queryFn: async () => {
      if (isNimiRuntimeBuild()) {
        return NIMI_OFFLINE_SERVER_CONFIGURATION;
      }
      const response = await Ape.configuration.get();

      if (response.status !== 200) {
        throw new Error(
          `Could not fetch configuration: ${response.body.message}`,
        );
      }
      return response.body.data;
    },
    staleTime,
    gcTime: Infinity,
  });
