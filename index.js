import express from "express";
import functions from "@google-cloud/functions-framework";
import { Logging } from "@google-cloud/logging";
import { registerNetworkApiCRM } from "./crm.js";
import callbackRouter from "./callback.js";

import path from "path";
import { fileURLToPath } from "url";


// ==========================================================
// EXPRESS
// ==========================================================

const app = express();

app.use(express.json());

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


// ==========================================================
// CONFIGURATION
// ==========================================================

// Projet où tourne networkapidemo
const CLOUD_RUN_PROJECT_ID =
  process.env.GOOGLE_CLOUD_PROJECT ||
  "prj-callbot-demos-assurance";


// Projet Dialogflow / Conversational Agents
const DIALOGFLOW_PROJECT_ID =
  process.env.DIALOGFLOW_PROJECT_ID ||
  "mon-projet-callbot-kheb";


// Agent Liv
const DIALOGFLOW_AGENT_ID =
  process.env.DIALOGFLOW_AGENT_ID ||
  "ce35e729-dd72-4389-bbf5-750e2e303c4a";


const DIALOGFLOW_LOCATION =
  process.env.DIALOGFLOW_LOCATION ||
  "europe-west1";


// Google Cloud Logging
const logging = new Logging({
  projectId: DIALOGFLOW_PROJECT_ID
});


// ==========================================================
// CALLBOT LIVE - CLOUD LOGGING CACHE
// ==========================================================
//
// The browser can poll /api/callbot-live frequently (for example every
// 500 ms), but Cloud Logging should not be queried on every HTTP request.
// We therefore cache the raw Dialogflow log entries for a short period.
//
// Default: 2 seconds. Can be overridden with:
// CALLBOT_LIVE_LOG_CACHE_TTL_MS
//
const CALLBOT_LIVE_LOG_CACHE_TTL_MS =
  Math.max(
    Number(process.env.CALLBOT_LIVE_LOG_CACHE_TTL_MS || 2000),
    500
  );

const callbotLiveLogCache =
  new Map();

const callbotLiveLogInFlight =
  new Map();


async function getCachedDialogflowEntries({
  filter,
  limit,
  cacheKey
}) {

  const now =
    Date.now();

  const cached =
    callbotLiveLogCache.get(
      cacheKey
    );

  // --------------------------------------------------------
  // FRESH CACHE
  // --------------------------------------------------------

  if (
    cached &&
    now - cached.updatedAt <
      CALLBOT_LIVE_LOG_CACHE_TTL_MS
  ) {

    return {
      entries:
        cached.entries,

      cacheStatus:
        "hit",

      cacheAgeMs:
        now - cached.updatedAt,

      cacheWarning:
        null
    };

  }


  // --------------------------------------------------------
  // ANOTHER REQUEST IS ALREADY REFRESHING THIS CACHE KEY
  //
  // This prevents several browser polls arriving at the same
  // time from creating several Cloud Logging read requests.
  // --------------------------------------------------------

  if (
    callbotLiveLogInFlight.has(
      cacheKey
    )
  ) {

    try {

      const entries =
        await callbotLiveLogInFlight.get(
          cacheKey
        );

      const refreshed =
        callbotLiveLogCache.get(
          cacheKey
        );

      return {
        entries,

        cacheStatus:
          "shared",

        cacheAgeMs:
          refreshed
            ? Date.now() - refreshed.updatedAt
            : 0,

        cacheWarning:
          null
      };

    } catch (error) {

      // If a refresh fails but we still have older data,
      // return it instead of breaking the live demo.

      if (cached) {

        return {
          entries:
            cached.entries,

          cacheStatus:
            "stale",

          cacheAgeMs:
            Date.now() - cached.updatedAt,

          cacheWarning:
            error.message
        };

      }

      throw error;
    }

  }


  // --------------------------------------------------------
  // CLOUD LOGGING REFRESH
  // --------------------------------------------------------

  const refreshPromise =
    logging.getEntries({

      filter,

      orderBy:
        "timestamp asc",

      pageSize:
        limit,

      autoPaginate:
        false

    })
    .then(([entries]) => {

      callbotLiveLogCache.set(
        cacheKey,
        {
          entries,
          updatedAt:
            Date.now()
        }
      );

      return entries;
    })
    .finally(() => {

      callbotLiveLogInFlight.delete(
        cacheKey
      );

    });


  callbotLiveLogInFlight.set(
    cacheKey,
    refreshPromise
  );


  try {

    const entries =
      await refreshPromise;

    return {
      entries,

      cacheStatus:
        "miss",

      cacheAgeMs:
        0,

      cacheWarning:
        null
    };

  } catch (error) {

    // Keep the previous data available if Google Cloud
    // temporarily returns RESOURCE_EXHAUSTED or another error.

    if (cached) {

      return {
        entries:
          cached.entries,

        cacheStatus:
          "stale",

        cacheAgeMs:
          Date.now() - cached.updatedAt,

        cacheWarning:
          error.message
      };

    }

    throw error;
  }

}


// ==========================================================
// CORS
// ==========================================================

app.use((req, res, next) => {

  res.header(
    "Access-Control-Allow-Origin",
    "*"
  );

  res.header(
    "Access-Control-Allow-Methods",
    "GET,POST,OPTIONS"
  );

  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );

  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }

  next();
});



// ==========================================================
// GENESYS CALLBACK
// ==========================================================

app.use(callbackRouter);


// ==========================================================
// NETWORK API CRM
// ==========================================================

registerNetworkApiCRM(app);

// ==========================================================
// UTILS
// ==========================================================

function normalizeTimestamp(value) {

  if (!value) {
    return new Date().toISOString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  try {

    const date = new Date(value);

    if (!Number.isNaN(date.getTime())) {
      return date.toISOString();
    }

  } catch (_) {
    // ignore
  }

  return String(value);
}


function extractSessionId(entry) {

  const labels =
    entry.metadata?.labels || {};

  if (labels.session_id) {
    return labels.session_id;
  }


  const diagnosticSession =
    entry.data?.queryResult
      ?.diagnosticInfo
      ?.["Session Id"];

  if (diagnosticSession) {
    return diagnosticSession;
  }


  const sessionPath =
    entry.data?.session;

  if (sessionPath) {

    const match =
      sessionPath.match(
        /\/sessions\/([^/]+)/
      );

    if (match) {
      return match[1];
    }

  }


  return null;
}


// ==========================================================
// CONTEXT VARIABLES
// ==========================================================
//
// On n'expose pas tout le contenu des logs.
// Notamment : email, adresse, date de naissance, etc.
// L'endpoint est destiné à la démo live.
//
// Les noms de variables existants sont conservés tels quels.
// ==========================================================

const SAFE_CONTEXT_KEYS = new Set([

  // Demo identity fields used only by the live monitor.
  // Sensitive fields such as email, address and birth date remain excluded.
  "customerId",
  "phoneNumber",
  "firstName",
  "lastName",
  "name",

  "requestType",

  "requestedLimit",

  "handoffRequested",
  "handoffReason",

  "selfServiceCompleted",

  "cardLimitChangeSuccess",

  "Decision",

  "identityVerified",
  "IdentityVerified",

  "RiskReason",

  "nvVerified",
  "NVVerified",

  "nvAuthorizationCompleted",
  "NVAuthorizationCompleted",

  "nvStatus",

  "simSwapDetected",
  "SimSwapSwapped",

  "kycMatchedCount",
  "KYCMatchedCount",

  "kycMismatchedCount",
  "KYCMismatchedCount",

  "trustScore",

  "endConversation",
  "endReason",

  "reason"

]);


function mergeSafeContext(target, source) {

  if (
    !source ||
    typeof source !== "object"
  ) {
    return;
  }

  for (
    const [key, value]
    of Object.entries(source)
  ) {

    if (!SAFE_CONTEXT_KEYS.has(key)) {
      continue;
    }

    // Ne jamais écraser une valeur utile
    // avec undefined, null ou une chaîne vide.
    if (
      value === undefined ||
      value === null ||
      (
        typeof value === "string" &&
        value.trim() === ""
      )
    ) {
      continue;
    }

    target[key] = value;
  }
}


// ==========================================================
// PLAYBOOK NAME
// ==========================================================

function getPlaybookName(block) {

  return (
    block
      ?.playbookTraceMetadata
      ?.displayName
    ||
    null
  );

}


// ==========================================================
// CLIENT TIMESTAMP
// ==========================================================

function getUserUtteranceTimestamp(
  traceBlocks,
  fallback
) {

  for (const block of traceBlocks) {

    const actions =
      block?.actions || [];

    for (const action of actions) {

      if (
        action?.userUtterance
      ) {

        return normalizeTimestamp(
          action.startTime ||
          action.completeTime ||
          fallback
        );

      }

    }

  }

  return fallback;
}


// ==========================================================
// RESPONSE MESSAGE FALLBACK
// ==========================================================

function extractResponseMessages(
  queryResult
) {

  const messages = [];

  const responseMessages =
    queryResult?.responseMessages || [];


  for (const response of responseMessages) {

    const texts =
      response?.text?.text;

    if (!Array.isArray(texts)) {
      continue;
    }


    for (const text of texts) {

      if (
        typeof text === "string" &&
        text.trim()
      ) {

        messages.push(
          text.trim()
        );

      }

    }

  }


  return [
    ...new Set(messages)
  ];
}


// ==========================================================
// TOOL RESULT SANITIZATION
// ==========================================================

function getToolResult(toolUse) {

  const action =
    toolUse?.action ||
    toolUse?.displayName ||
    "unknown";


  const rawOutput =
    toolUse
      ?.outputActionParameters
      ?.[200]
    ||
    toolUse
      ?.outputActionParameters
      ?.["200"]
    ||
    {};


  // Number Verification

  if (
    action ===
    "getNumberVerificationStatus"
  ) {

    return {

      status:
        rawOutput.status,

      authorizationCompleted:
        rawOutput.authorizationCompleted,

      numberVerified:
        rawOutput.numberVerified,

      canContinue:
        rawOutput.canContinue,

      linkClicked:
        rawOutput.linkClicked,

      message:
        rawOutput.message

    };

  }


  // SIM Swap

  if (
    action ===
    "checkSimSwap"
  ) {

    return {

      swapped:
        rawOutput.swapped,

      riskLevel:
        rawOutput.riskLevel,

      maxAge:
        rawOutput.maxAge,

      message:
        rawOutput.message

    };

  }


  // KYC

  if (
    action ===
    "checkKyc"
  ) {

    return {

      status:
        rawOutput.status,

      matchedCount:
        rawOutput.matchedCount,

      mismatchedCount:
        rawOutput.mismatchedCount,

      nameMatch:
        rawOutput.nameMatch,

      givenNameMatch:
        rawOutput.givenNameMatch,

      familyNameMatch:
        rawOutput.familyNameMatch,

      birthdateMatch:
        rawOutput.birthdateMatch,

      emailMatch:
        rawOutput.emailMatch,

      addressMatch:
        rawOutput.addressMatch,

      localityMatch:
        rawOutput.localityMatch,

      postalCodeMatch:
        rawOutput.postalCodeMatch,

      countryMatch:
        rawOutput.countryMatch,

      message:
        rawOutput.message

    };

  }


  // Unknown tools:
  // do not expose raw payload because it may contain PII.

  return {
    status: "completed"
  };

}


// ==========================================================
// NEW SESSION
// ==========================================================

function createSession(
  sessionId,
  timestamp
) {

  return {

    sessionId,

    startedAt:
      timestamp,

    updatedAt:
      timestamp,

    currentPlaybook:
      null,

    context: {},

    events: [],

    technicalEvents: [],

    tools: [],

    playbooks: []

  };

}


// ==========================================================
// REMOVE DUPLICATE EVENTS
// ==========================================================

function uniqueById(array) {

  const map =
    new Map();


  for (const item of array) {

    map.set(
      item.id,
      item
    );

  }


  return [
    ...map.values()
  ];

}


// ==========================================================
// PROCESS FINAL RESPONSE
// ==========================================================

function processFinalResponse(
  entry,
  session
) {

  const data =
    entry.data || {};


  // --------------------------------------------------------
  // IMPORTANT
  //
  // We only process FINAL responses.
  //
  // Dialogflow produces PARTIAL + FINAL records for the
  // same responseId. Processing both would duplicate
  // conversation messages.
  // --------------------------------------------------------

  if (
    data.responseType !== "FINAL"
  ) {
    return;
  }


  const queryResult =
    data.queryResult || {};


  const responseId =
    data.responseId ||
    entry.metadata?.insertId ||
    crypto.randomUUID();


  const entryTimestamp =
    normalizeTimestamp(
      entry.metadata?.timestamp ||
      entry.metadata?.receiveTimestamp
    );


  const traceBlocks =
    Array.isArray(
      queryResult.traceBlocks
    )
      ? queryResult.traceBlocks
      : [];


  // --------------------------------------------------------
  // GLOBAL PARAMETERS
  // --------------------------------------------------------

  mergeSafeContext(
    session.context,
    queryResult.parameters
  );


  // --------------------------------------------------------
  // CLIENT MESSAGE
  //
  // queryResult.transcript is used instead of
  // userUtterance because the trace may contain synthetic
  // utterances such as the initial "Hello".
  // --------------------------------------------------------

  const transcript =
    typeof queryResult.transcript === "string"
      ? queryResult.transcript.trim()
      : "";


  if (transcript) {

    const timestamp =
      getUserUtteranceTimestamp(
        traceBlocks,
        entryTimestamp
      );


    session.events.push({

      id:
        `${responseId}|client|${transcript}`,

      type:
        "message",

      speaker:
        "client",

      text:
        transcript,

      timestamp

    });

  }


  let agentMessageFound = false;


  // --------------------------------------------------------
  // TRACE BLOCKS
  // --------------------------------------------------------

  for (const block of traceBlocks) {

    const playbookName =
      getPlaybookName(block);


    if (playbookName) {

      session.currentPlaybook =
        playbookName;


      const playbookEvent = {

        id:
          `${responseId}|playbook|` +
          `${playbookName}|` +
          `${block.startTime || ""}`,

        name:
          playbookName,

        state:
          block.endState ||
          null,

        startTime:
          normalizeTimestamp(
            block.startTime ||
            entryTimestamp
          ),

        completeTime:
          normalizeTimestamp(
            block.completeTime ||
            entryTimestamp
          )

      };


      session.playbooks.push(
        playbookEvent
      );


      session.technicalEvents.push({

        ...playbookEvent,

        type:
          "playbook"

      });

    }


    // ------------------------------------------------------
    // Playbook output parameters
    //
    // Important for Card Limit Self Service:
    // requestedLimit
    // identityVerified
    // Decision
    // NV result
    // SIM Swap
    // KYC
    // etc.
    // ------------------------------------------------------

    mergeSafeContext(
      session.context,
      block.outputParameters
    );


    const actions =
      Array.isArray(block.actions)
        ? block.actions
        : [];


    // ------------------------------------------------------
    // ACTIONS
    // ------------------------------------------------------

    for (const action of actions) {


      // ====================================================
      // LIV MESSAGE
      // ====================================================

      const agentText =
        action
          ?.agentUtterance
          ?.text;


      if (
        typeof agentText === "string" &&
        agentText.trim()
      ) {

        agentMessageFound =
          true;


        const text =
          agentText.trim();


        session.events.push({

          id:
            `${responseId}|liv|` +
            `${text}|` +
            `${action.startTime || ""}`,

          type:
            "message",

          speaker:
            "liv",

          text,

          playbook:
            playbookName,

          timestamp:
            normalizeTimestamp(
              action.startTime ||
              action.completeTime ||
              entryTimestamp
            )

        });

      }


      // ====================================================
      // TOOL USE
      // ====================================================

      if (
        action?.toolUse
      ) {

        const toolUse =
          action.toolUse;


        const toolAction =
          toolUse.action ||
          toolUse.displayName ||
          "unknown";


        const toolEvent = {

          id:
            `${responseId}|tool|` +
            `${toolAction}|` +
            `${action.startTime || ""}`,

          action:
            toolAction,

          displayName:
            toolUse.displayName ||
            null,

          playbook:
            playbookName,

          status:
            "completed",

          result:
            getToolResult(
              toolUse
            ),

          startTime:
            normalizeTimestamp(
              action.startTime ||
              entryTimestamp
            ),

          completeTime:
            normalizeTimestamp(
              action.completeTime ||
              entryTimestamp
            )

        };


        session.tools.push(
          toolEvent
        );


        session.technicalEvents.push({

          ...toolEvent,

          type:
            "tool"

        });

      }


      // ====================================================
      // PLAYBOOK INVOCATION
      // ====================================================

      if (
        action?.playbookInvocation
      ) {

        const invocation =
          action.playbookInvocation;


        const invocationName =
          invocation.displayName ||
          "Playbook";


        // Keep outputs from the invoked playbook.
        // They can be more useful than queryResult.parameters.

        mergeSafeContext(

          session.context,

          invocation
            ?.playbookOutput
            ?.actionParameters

        );


        const invocationEvent = {

          id:
            `${responseId}|invocation|` +
            `${invocationName}|` +
            `${action.startTime || ""}`,

          type:
            "playbookInvocation",

          name:
            invocationName,

          state:
            invocation.playbookState ||
            null,

          timestamp:
            normalizeTimestamp(
              action.startTime ||
              action.completeTime ||
              entryTimestamp
            )

        };


        session.technicalEvents.push(
          invocationEvent
        );

      }

    }

  }



  // --------------------------------------------------------
  // GENERATIVE ACTION TRACING
  //
  // Conversational Agents / Dialogflow CX may expose tool
  // calls in:
  //
  // queryResult.generativeInfo.actionTracingInfo.actions
  //
  // rather than inside traceBlocks[].actions.
  //
  // Without parsing this path, the conversation transcript
  // can look correct while the live Network API monitor
  // remains stuck on WAIT.
  // --------------------------------------------------------

  const generativeActions =
    Array.isArray(
      queryResult
        ?.generativeInfo
        ?.actionTracingInfo
        ?.actions
    )
      ? queryResult
          .generativeInfo
          .actionTracingInfo
          .actions
      : [];


  for (const action of generativeActions) {

    if (!action?.toolUse) {
      continue;
    }

    const toolUse =
      action.toolUse;

    const toolAction =
      toolUse.action ||
      toolUse.displayName ||
      "unknown";

    const toolEvent = {

      id:
        `${responseId}|tool|` +
        `${toolAction}|` +
        `${action.startTime || ""}`,

      action:
        toolAction,

      displayName:
        toolUse.displayName ||
        null,

      playbook:
        session.currentPlaybook,

      status:
        "completed",

      result:
        getToolResult(
          toolUse
        ),

      startTime:
        normalizeTimestamp(
          action.startTime ||
          entryTimestamp
        ),

      completeTime:
        normalizeTimestamp(
          action.completeTime ||
          entryTimestamp
        )

    };


    session.tools.push(
      toolEvent
    );


    session.technicalEvents.push({

      ...toolEvent,

      type:
        "tool"

    });

  }


  // --------------------------------------------------------
  // FALLBACK BOT RESPONSE
  //
  // If no AGENT_UTTERANCE exists in traceBlocks,
  // read responseMessages.
  // --------------------------------------------------------

  if (!agentMessageFound) {

    const messages =
      extractResponseMessages(
        queryResult
      );


    for (const text of messages) {

      session.events.push({

        id:
          `${responseId}|liv|${text}`,

        type:
          "message",

        speaker:
          "liv",

        text,

        playbook:
          session.currentPlaybook,

        timestamp:
          entryTimestamp

      });

    }

  }

}


// ==========================================================
// HEALTH
// ==========================================================

app.get(
  "/health",
  (req, res) => {

    return res.status(200).json({

      ok: true,

      service:
        "orange-network-api-demo",

      cloudRunProject:
        CLOUD_RUN_PROJECT_ID,

      dialogflowProject:
        DIALOGFLOW_PROJECT_ID,

      dialogflowAgent:
        DIALOGFLOW_AGENT_ID,

      dialogflowLocation:
        DIALOGFLOW_LOCATION,

      timestamp:
        new Date().toISOString()

    });

  }
);


// ==========================================================
// CALLBOT LIVE API
// ==========================================================

app.get(
  "/api/callbot-live",
  async (req, res) => {

    res.setHeader(
      "Cache-Control",
      "no-store, max-age=0"
    );

    try {


      // ----------------------------------------------------
      // TIME WINDOW
      // ----------------------------------------------------

      const requestedMinutes =
        Number(
          req.query.minutes ||
          30
        );


      const minutes =
        Math.min(
          Math.max(
            requestedMinutes,
            1
          ),
          120
        );


      const since =
        new Date(
          Date.now() -
          minutes * 60 * 1000
        );


      // ----------------------------------------------------
      // MAX LOG ENTRIES
      // ----------------------------------------------------

      const requestedLimit =
        Number(
          req.query.limit ||
          300
        );


      const limit =
        Math.min(
          Math.max(
            requestedLimit,
            50
          ),
          500
        );


      // ----------------------------------------------------
      // LOG FILTER
      // ----------------------------------------------------

      const logName =
        `projects/${DIALOGFLOW_PROJECT_ID}` +
        `/logs/dialogflow-runtime.googleapis.com%2Frequests`;


      const filterParts = [

        `logName="${logName}"`,

        `timestamp >= "${since.toISOString()}"`

      ];


      if (DIALOGFLOW_AGENT_ID) {

        filterParts.push(
          `labels.agent_id="${DIALOGFLOW_AGENT_ID}"`
        );

      }


      const filter =
        filterParts.join(
          " AND "
        );


      // ----------------------------------------------------
      // GET LOGS
      // ----------------------------------------------------

      const cacheKey =
        [
          `minutes:${minutes}`,
          `limit:${limit}`,
          `agent:${DIALOGFLOW_AGENT_ID || "all"}`
        ].join("|");


      const {
        entries,
        cacheStatus,
        cacheAgeMs,
        cacheWarning
      } =
        await getCachedDialogflowEntries({

          filter,

          limit,

          cacheKey

        });


      // ----------------------------------------------------
      // BUILD SESSIONS
      // ----------------------------------------------------

      const sessionMap =
        new Map();


      for (const entry of entries) {

        const sessionId =
          extractSessionId(
            entry
          );


        if (!sessionId) {
          continue;
        }


        const timestamp =
          normalizeTimestamp(
            entry.metadata?.timestamp ||
            entry.metadata?.receiveTimestamp
          );


        if (
          !sessionMap.has(
            sessionId
          )
        ) {

          sessionMap.set(

            sessionId,

            createSession(
              sessionId,
              timestamp
            )

          );

        }


        const session =
          sessionMap.get(
            sessionId
          );


        if (
          timestamp <
          session.startedAt
        ) {

          session.startedAt =
            timestamp;

        }


        if (
          timestamp >
          session.updatedAt
        ) {

          session.updatedAt =
            timestamp;

        }


        processFinalResponse(
          entry,
          session
        );

      }


      // ----------------------------------------------------
      // DEDUPE + SORT EACH SESSION
      // ----------------------------------------------------

      const sessions =
        [];


      for (
        const session
        of sessionMap.values()
      ) {

        session.events =
          uniqueById(
            session.events
          );


        session.events.sort(
          (a, b) =>
            new Date(a.timestamp) -
            new Date(b.timestamp)
        );


        session.tools =
          uniqueById(
            session.tools
          );


        session.tools.sort(
          (a, b) =>
            new Date(a.startTime) -
            new Date(b.startTime)
        );


        session.playbooks =
          uniqueById(
            session.playbooks
          );


        session.playbooks.sort(
          (a, b) =>
            new Date(a.startTime) -
            new Date(b.startTime)
        );


        session.technicalEvents =
          uniqueById(
            session.technicalEvents
          );


        session.technicalEvents.sort(
          (a, b) =>
            new Date(
              a.timestamp ||
              a.startTime
            ) -
            new Date(
              b.timestamp ||
              b.startTime
            )
        );


        sessions.push(
          session
        );

      }


      // newest first

      sessions.sort(
        (a, b) =>
          new Date(b.updatedAt) -
          new Date(a.updatedAt)
      );


      // ----------------------------------------------------
      // SELECT SESSION
      // ----------------------------------------------------

      const requestedSession =
        req.query.session;


      let activeSession =
        null;


      if (requestedSession) {

        activeSession =
          sessions.find(
            session =>
              session.sessionId ===
              requestedSession
          )
          ||
          null;

      } else {

        activeSession =
          sessions[0] ||
          null;

      }


      // ----------------------------------------------------
      // SESSION SUMMARIES
      // ----------------------------------------------------

      const sessionSummaries =
        sessions.map(
          session => ({

            sessionId:
              session.sessionId,

            startedAt:
              session.startedAt,

            updatedAt:
              session.updatedAt,

            currentPlaybook:
              session.currentPlaybook,

            messageCount:
              session.events.length,

            requestType:
              session.context.requestType,

            requestedLimit:
              session.context.requestedLimit,

            Decision:
              session.context.Decision,

            handoffRequested:
              session.context.handoffRequested

          })
        );


      // ----------------------------------------------------
      // RESPONSE
      // ----------------------------------------------------

      return res.status(200).json({

        ok: true,

        cloudRunProject:
          CLOUD_RUN_PROJECT_ID,

        dialogflowProject:
          DIALOGFLOW_PROJECT_ID,

        dialogflowAgent:
          DIALOGFLOW_AGENT_ID,

        windowMinutes:
          minutes,

        logsRead:
          entries.length,

        parserVersion:
          "callbot-live-v2-generative-actions",

        cache: {
          status:
            cacheStatus,

          ageMs:
            cacheAgeMs,

          ttlMs:
            CALLBOT_LIVE_LOG_CACHE_TTL_MS,

          warning:
            cacheWarning
            ||
            null
        },

        sessionCount:
          sessions.length,

        activeSessionId:
          activeSession
            ?.sessionId
          ||
          null,

        sessions:
          sessionSummaries,

        events:
          activeSession
            ?.events
          ||
          [],

        context:
          activeSession
            ?.context
          ||
          {},

        currentPlaybook:
          activeSession
            ?.currentPlaybook
          ||
          null,

        tools:
          activeSession
            ?.tools
          ||
          [],

        playbooks:
          activeSession
            ?.playbooks
          ||
          [],

        technicalEvents:
          activeSession
            ?.technicalEvents
          ||
          [],

        timestamp:
          new Date().toISOString()

      });


    } catch (error) {

      console.error(
        "Error reading Dialogflow logs:",
        error
      );


      return res.status(500).json({

        ok: false,

        cloudRunProject:
          CLOUD_RUN_PROJECT_ID,

        dialogflowProject:
          DIALOGFLOW_PROJECT_ID,

        dialogflowAgent:
          DIALOGFLOW_AGENT_ID,

        error:
          error.message,

        timestamp:
          new Date().toISOString()

      });

    }

  }
);


// ==========================================================
// Static bilingual UI dictionary, no credentials exposed.
app.get('/i18n.js', (req, res) => {
  res.type('application/javascript; charset=utf-8');
  res.sendFile(path.join(__dirname, 'i18n.js'));
});

// HTML PAGE
// ==========================================================

app.get(
  "/",
  (req, res) => {

    res.setHeader(
      "Content-Type",
      "text/html; charset=utf-8"
    );


    res.sendFile(
      path.join(
        __dirname,
        "index.html"
      )
    );

  }
);


// ==========================================================
// CLOUD RUN FUNCTIONS FRAMEWORK
// ==========================================================

functions.http(
  "orangewebdemo",
  app
);
