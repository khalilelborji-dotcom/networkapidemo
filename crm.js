import { Storage } from "@google-cloud/storage";
import XLSX from "xlsx";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const storage = new Storage();

export const NETWORK_API_EXCEL_URI =
  process.env.NETWORK_API_EXCEL_URI ||
  "https://storage.googleapis.com/aeroport_toulouse/Evenements/NetworkAPI_CRM.xlsx";

export const NETWORK_API_SHEET_NAME = "customers";

export const NETWORK_API_HEADER = [
  "phoneNumber",
  "givenName",
  "familyName",
  "birthdate",
  "email",
  "address",
  "locality",
  "postalCode",
  "country",
  "useCase",
  "riskLevel",
  "createdAt",
  "updatedAt"
];

const PLAYGROUND_API_BASE_URL =
  process.env.PLAYGROUND_API_BASE_URL ||
  "https://networkapiserver-925783433212.europe-west1.run.app";

function parseGcsUri(uri) {
  const prefix = "https://storage.googleapis.com/";

  if (!uri || !uri.startsWith(prefix)) {
    throw new Error(
      "NETWORK_API_EXCEL_URI must use https://storage.googleapis.com/<bucket>/<object>"
    );
  }

  const rest = uri.slice(prefix.length);
  const slashIndex = rest.indexOf("/");

  if (slashIndex <= 0 || slashIndex === rest.length - 1) {
    throw new Error("Invalid Google Cloud Storage URI");
  }

  return {
    bucket: rest.slice(0, slashIndex),
    name: rest.slice(slashIndex + 1)
  };
}

function normalizePhoneNumber(phoneNumber) {
  if (!phoneNumber) return null;

  let phone = String(phoneNumber)
    .trim()
    .replace(/[^\d+]/g, "");

  if (phone.startsWith("00")) {
    phone = "+" + phone.slice(2);
  }

  if (phone.startsWith("06") || phone.startsWith("07")) {
    phone = "+33" + phone.slice(1);
  }

  return /^\+33[67]\d{8}$/.test(phone) ? phone : null;
}

function normalizeText(value, fallback = "") {
  if (value === undefined || value === null) return fallback;
  return String(value).trim();
}

function canonicalDemoCustomer(body = {}) {
  const normalizedPhone = normalizePhoneNumber(body.phoneNumber);

  if (!normalizedPhone) {
    const error = new Error(
      "phoneNumber must be a valid French mobile number"
    );
    error.statusCode = 400;
    error.code = "invalid_phone_number";
    throw error;
  }

  const givenName = normalizeText(body.givenName, "Jean") || "Jean";
  const familyName = normalizeText(body.familyName, "Dupont") || "Dupont";

  return {
    phoneNumber: normalizedPhone,
    givenName,
    familyName,
    birthdate:
      normalizeText(body.birthdate, "1985-06-12") ||
      "1985-06-12",
    email:
      normalizeText(body.email, "jean.dupont@example.com") ||
      "jean.dupont@example.com",
    address:
      normalizeText(body.address, "12 avenue des Vacances") ||
      "12 avenue des Vacances",
    locality:
      normalizeText(body.locality, "Paris") ||
      "Paris",
    postalCode:
      normalizeText(body.postalCode, "75001") ||
      "75001",
    country:
      normalizeText(body.country, "FR").toUpperCase() ||
      "FR",
    useCase:
      normalizeText(body.useCase, "banking_travel") ||
      "banking_travel",
    riskLevel:
      normalizeText(body.riskLevel, "normal") ||
      "normal",
    travelContext:
      normalizeText(body.travelContext, "abroad_holidays") ||
      "abroad_holidays",
    customComment:
      normalizeText(body.customComment)
  };
}

async function loadWorkbook() {
  const { bucket, name } = parseGcsUri(NETWORK_API_EXCEL_URI);
  const file = storage.bucket(bucket).file(name);
  const [exists] = await file.exists();

  if (!exists) {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([NETWORK_API_HEADER]);

    XLSX.utils.book_append_sheet(
      wb,
      ws,
      NETWORK_API_SHEET_NAME
    );

    await saveWorkbook(file, wb);

    return { wb, ws, file };
  }

  const [buffer] = await file.download();
  const wb = XLSX.read(buffer, { type: "buffer" });

  let ws = wb.Sheets[NETWORK_API_SHEET_NAME];

  if (!ws) {
    ws = XLSX.utils.aoa_to_sheet([NETWORK_API_HEADER]);
    XLSX.utils.book_append_sheet(
      wb,
      ws,
      NETWORK_API_SHEET_NAME
    );
    await saveWorkbook(file, wb);
  }

  validateWorksheet(ws);

  return { wb, ws, file };
}

function validateWorksheet(ws) {
  const rows = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: ""
  });

  if (!rows.length) return;

  const header = rows[0].map(value => String(value).trim());

  if (!header.includes("phoneNumber")) {
    throw new Error(
      'Invalid NetworkAPI_CRM.xlsx header: missing "phoneNumber" column'
    );
  }
}

async function saveWorkbook(file, wb) {
  const buffer = XLSX.write(wb, {
    type: "buffer",
    bookType: "xlsx"
  });

  await file.save(buffer, {
    contentType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  });
}

function readCustomers(ws) {
  return XLSX.utils
    .sheet_to_json(ws, { defval: "" })
    .filter(customer =>
      String(customer.phoneNumber || "").trim() !== ""
    );
}

async function writeCustomers({ wb, file }, customers) {
  const ws = XLSX.utils.json_to_sheet(customers, {
    header: NETWORK_API_HEADER
  });

  wb.Sheets[NETWORK_API_SHEET_NAME] = ws;

  if (!wb.SheetNames.includes(NETWORK_API_SHEET_NAME)) {
    wb.SheetNames.push(NETWORK_API_SHEET_NAME);
  }

  await saveWorkbook(file, wb);
}

async function upsertCustomerRecord(body = {}) {
  const customerInput = canonicalDemoCustomer(body);
  const workbook = await loadWorkbook();
  const customers = readCustomers(workbook.ws);
  const now = new Date().toISOString();

  const existingIndex = customers.findIndex(
    item =>
      String(item.phoneNumber).trim() ===
      customerInput.phoneNumber
  );

  const values = {
    phoneNumber: customerInput.phoneNumber,
    givenName: customerInput.givenName,
    familyName: customerInput.familyName,
    birthdate: customerInput.birthdate,
    email: customerInput.email,
    address: customerInput.address,
    locality: customerInput.locality,
    postalCode: customerInput.postalCode,
    country: customerInput.country,
    useCase: customerInput.useCase,
    riskLevel: customerInput.riskLevel
  };

  let status;
  let customer;

  if (existingIndex >= 0) {
    const existing = customers[existingIndex];

    customer = {
      ...existing,
      ...values,
      createdAt: existing.createdAt || now,
      updatedAt: now
    };

    customers[existingIndex] = customer;
    status = "updated";
  } else {
    customer = {
      ...values,
      createdAt: now,
      updatedAt: now
    };

    customers.push(customer);
    status = "created";
  }

  await writeCustomers(workbook, customers);

  return { status, customer };
}

async function getCustomerRecord(phoneNumber) {
  const normalizedPhone = normalizePhoneNumber(phoneNumber);

  if (!normalizedPhone) {
    const error = new Error(
      "phoneNumber must be a valid French mobile number"
    );
    error.statusCode = 400;
    error.code = "invalid_phone_number";
    throw error;
  }

  const { ws } = await loadWorkbook();
  const customers = readCustomers(ws);

  return (
    customers.find(
      item =>
        String(item.phoneNumber).trim() === normalizedPhone
    ) || null
  );
}

async function deleteCustomerRecord(phoneNumber) {
  const normalizedPhone = normalizePhoneNumber(phoneNumber);

  if (!normalizedPhone) {
    const error = new Error(
      "phoneNumber must be a valid French mobile number"
    );
    error.statusCode = 400;
    error.code = "invalid_phone_number";
    throw error;
  }

  const workbook = await loadWorkbook();
  const customers = readCustomers(workbook.ws);

  const filteredCustomers = customers.filter(
    item =>
      String(item.phoneNumber).trim() !== normalizedPhone
  );

  if (filteredCustomers.length === customers.length) {
    return {
      deleted: false,
      found: false,
      phoneNumber: normalizedPhone
    };
  }

  await writeCustomers(workbook, filteredCustomers);

  return {
    deleted: true,
    found: true,
    phoneNumber: normalizedPhone
  };
}

function playgroundPayload(customer) {
  return {
    phoneNumber: customer.phoneNumber,
    givenName: customer.givenName,
    familyName: customer.familyName,
    name:
      `${customer.givenName} ${customer.familyName}`.trim(),
    birthdate: customer.birthdate,
    email: customer.email,
    address: customer.address,
    locality: customer.locality,
    postalCode: customer.postalCode,
    countryCodeForKyc: customer.country,
    useCase: customer.useCase,
    travelContext:
      customer.travelContext || "abroad_holidays",
    riskLevel: customer.riskLevel,
    customComment: customer.customComment || "",
    source: "networkapidemo_crm",
    sector: "customer_relationship"
  };
}

async function callJson(url, options = {}) {
  const response = await fetch(url, options);
  const rawText = await response.text();

  let data;

  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { raw: rawText };
  }

  if (!response.ok) {
    const error = new Error(
      data.message ||
      data.error?.message ||
      `HTTP ${response.status}`
    );

    error.statusCode = response.status;
    error.remote = data;
    throw error;
  }

  return data;
}

async function syncPlayground(customer) {
  return callJson(
    `${PLAYGROUND_API_BASE_URL}/api/test-number/create`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(
        playgroundPayload(customer)
      )
    }
  );
}

async function deletePlayground(phoneNumber) {
  const encodedPhone =
    encodeURIComponent(phoneNumber);

  return callJson(
    `${PLAYGROUND_API_BASE_URL}/api/test-number/${encodedPhone}`,
    {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json"
      }
    }
  );
}

async function listCustomers(req, res) {
  try {
    const { ws } = await loadWorkbook();
    const customers = readCustomers(ws);

    return res.status(200).json({
      ok: true,
      count: customers.length,
      customers
    });
  } catch (error) {
    console.error("Network API CRM list error:", error);

    return res.status(500).json({
      ok: false,
      status: "server_error",
      error: error.message
    });
  }
}

async function getCustomer(req, res) {
  try {
    const customer = await getCustomerRecord(
      req.body?.phoneNumber
    );

    const normalizedPhone = normalizePhoneNumber(
      req.body?.phoneNumber
    );

    if (!customer) {
      return res.status(200).json({
        ok: true,
        found: false,
        phoneNumber: normalizedPhone
      });
    }

    return res.status(200).json({
      ok: true,
      found: true,
      customer
    });
  } catch (error) {
    console.error("Network API CRM get error:", error);

    return res
      .status(error.statusCode || 500)
      .json({
        ok: false,
        status: error.code || "server_error",
        error: error.message
      });
  }
}

async function upsertCustomer(req, res) {
  try {
    const result =
      await upsertCustomerRecord(req.body || {});

    return res.status(200).json({
      ok: true,
      ...result
    });
  } catch (error) {
    console.error(
      "Network API CRM upsert error:",
      error
    );

    return res
      .status(error.statusCode || 500)
      .json({
        ok: false,
        status: error.code || "server_error",
        error: error.message
      });
  }
}

async function deleteCustomer(req, res) {
  try {
    const result =
      await deleteCustomerRecord(
        req.body?.phoneNumber
      );

    return res.status(200).json({
      ok: true,
      ...result
    });
  } catch (error) {
    console.error(
      "Network API CRM delete error:",
      error
    );

    return res
      .status(error.statusCode || 500)
      .json({
        ok: false,
        status: error.code || "server_error",
        error: error.message
      });
  }
}

/*
 * Initial demo preparation:
 * same identity data -> CRM + Orange Playground.
 * This gives KYC Match a clean MATCH baseline.
 */
async function syncDemoCustomer(req, res) {
  try {
    const customerInput =
      canonicalDemoCustomer(req.body || {});

    const playground =
      await syncPlayground(customerInput);

    const crm =
      await upsertCustomerRecord(customerInput);

    return res.status(200).json({
      ok: true,
      status: "synchronized",
      message:
        "Client synchronized in CRM and Orange Playground.",
      customer: crm.customer,
      crmStatus: crm.status,
      playground
    });
  } catch (error) {
    console.error(
      "Demo customer sync error:",
      error
    );

    return res
      .status(error.statusCode || 500)
      .json({
        ok: false,
        status: "sync_failed",
        message: error.message,
        remote: error.remote || null
      });
  }
}

/*
 * Deliberate KYC mismatch scenario:
 * update enterprise/CRM data only.
 * Orange Playground remains unchanged.
 */
async function updateDemoCustomerCrmOnly(req, res) {
  try {
    const crm =
      await upsertCustomerRecord(req.body || {});

    return res.status(200).json({
      ok: true,
      status: "crm_only_updated",
      message:
        "CRM updated. Playground was intentionally left unchanged.",
      customer: crm.customer
    });
  } catch (error) {
    console.error(
      "Demo CRM-only update error:",
      error
    );

    return res
      .status(error.statusCode || 500)
      .json({
        ok: false,
        status: "crm_update_failed",
        message: error.message
      });
  }
}

/*
 * Restore a KYC MATCH baseline:
 * read the current customer from CRM and push it to Playground.
 */
async function resyncDemoCustomerPlayground(req, res) {
  try {
    const customer =
      await getCustomerRecord(
        req.body?.phoneNumber
      );

    if (!customer) {
      return res.status(404).json({
        ok: false,
        status: "customer_not_found",
        message:
          "Customer not found in CRM."
      });
    }

    const customerForPlayground = {
      ...customer,
      travelContext:
        normalizeText(
          req.body?.travelContext,
          "abroad_holidays"
        ) || "abroad_holidays",
      customComment:
        normalizeText(req.body?.customComment)
    };

    const playground =
      await syncPlayground(customerForPlayground);

    return res.status(200).json({
      ok: true,
      status: "playground_resynchronized",
      message:
        "Orange Playground realigned with current CRM data.",
      customer,
      playground
    });
  } catch (error) {
    console.error(
      "Demo Playground resync error:",
      error
    );

    return res
      .status(error.statusCode || 500)
      .json({
        ok: false,
        status: "playground_resync_failed",
        message: error.message,
        remote: error.remote || null
      });
  }
}

async function deleteDemoCustomer(req, res) {
  try {
    const normalizedPhone =
      normalizePhoneNumber(
        req.body?.phoneNumber
      );

    if (!normalizedPhone) {
      return res.status(400).json({
        ok: false,
        status: "invalid_phone_number",
        message:
          "phoneNumber must be a valid French mobile number"
      });
    }

    const results = await Promise.allSettled([
      deletePlayground(normalizedPhone),
      deleteCustomerRecord(normalizedPhone)
    ]);

    const playgroundResult = results[0];
    const crmResult = results[1];

    const playgroundOk =
      playgroundResult.status === "fulfilled";
    const crmOk =
      crmResult.status === "fulfilled";

    return res
      .status(playgroundOk && crmOk ? 200 : 207)
      .json({
        ok: playgroundOk && crmOk,
        status:
          playgroundOk && crmOk
            ? "deleted"
            : "partial_delete",
        phoneNumber: normalizedPhone,
        playground:
          playgroundOk
            ? playgroundResult.value
            : {
                ok: false,
                error:
                  playgroundResult.reason?.message
              },
        crm:
          crmOk
            ? crmResult.value
            : {
                ok: false,
                error:
                  crmResult.reason?.message
              }
      });
  } catch (error) {
    console.error(
      "Demo customer delete error:",
      error
    );

    return res.status(500).json({
      ok: false,
      status: "server_error",
      message: error.message
    });
  }
}

async function health(req, res) {
  try {
    const { ws } = await loadWorkbook();
    const customers = readCustomers(ws);

    return res.status(200).json({
      ok: true,
      service: "networkapi-crm",
      sheet: NETWORK_API_SHEET_NAME,
      customerCount: customers.length,
      playgroundApiBaseUrl:
        PLAYGROUND_API_BASE_URL,
      time: new Date().toISOString()
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      error: error.message
    });
  }
}

export function registerNetworkApiCRM(app) {
  // CRM web page
  app.get("/networkapi/crm", (req, res) => {
    res.sendFile(
      path.join(__dirname, "networkAPICRM.html")
    );
  });

  app.get("/networkAPICRM.html", (req, res) => {
    res.sendFile(
      path.join(__dirname, "networkAPICRM.html")
    );
  });

  // Standard CRM API
  app.post(
    "/networkapi/customer/list",
    listCustomers
  );

  app.post(
    "/networkapi/customer/get",
    getCustomer
  );

  app.post(
    "/networkapi/customer/upsert",
    upsertCustomer
  );

  app.post(
    "/networkapi/customer/delete",
    deleteCustomer
  );

  // Demo orchestration API
  app.post(
    "/networkapi/demo-customer/sync",
    syncDemoCustomer
  );

  app.post(
    "/networkapi/demo-customer/update-crm",
    updateDemoCustomerCrmOnly
  );

  app.post(
    "/networkapi/demo-customer/sync-playground",
    resyncDemoCustomerPlayground
  );

  app.post(
    "/networkapi/demo-customer/delete",
    deleteDemoCustomer
  );

  app.get(
    "/networkapi/health",
    health
  );
}
