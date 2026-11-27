import express from "express";
import axios from "axios";
import { randomUUID } from "node:crypto";

const router = express.Router();

const GENESYS_REGION = "mypurecloud.ie";
const CONTACT_LIST_ID = "8347dfbe-fbe1-4344-9478-269242a9f87b";

async function getGenesysToken() {
  const clientId = process.env.GENESYS_CLIENT_ID;
  const clientSecret = process.env.GENESYS_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error(
      "Missing GENESYS_CLIENT_ID or GENESYS_CLIENT_SECRET environment variable"
    );
  }

  const credentials = Buffer.from(
    `${clientId}:${clientSecret}`
  ).toString("base64");

  const response = await axios.post(
    `https://login.${GENESYS_REGION}/oauth/token`,
    "grant_type=client_credentials",
    {
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      timeout: 10000
    }
  );

  return response.data.access_token;
}

router.post("/request-callback", async (req, res) => {
  try {
    const {
      firstName = "",
      lastName = "",
      phoneNumber,
      company = "",
      email = "",
      callingNumber = "",
      registrationid = ""
    } = req.body || {};

    if (!phoneNumber || typeof phoneNumber !== "string") {
      return res.status(400).json({
        ok: false,
        error: "phoneNumber is required"
      });
    }

    const token = await getGenesysToken();
    const uniqueId = `callback-${randomUUID()}`;

    const contact = [
      {
        data: {
          uniqueid: uniqueId,
          firstName,
          lastName,
          Telephone: phoneNumber,
          company,
          email,
          phoneType: "Portable",
          timezone: "",
          "EmailLastAttempt-email": "",
          "EmailLastResult-email": "",
          "ContactableByEmail-email": "",
          "EmailLastAttemptCampaign-email": "",
          callingNumber,
          registrationid
        },
        callable: true,
        phoneNumberStatus: {
          Telephone: {
            callable: true
          }
        }
      }
    ];

    const genesysResponse = await axios.post(
      `https://api.${GENESYS_REGION}/api/v2/outbound/contactlists/${CONTACT_LIST_ID}/contacts?priority=true`,
      contact,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        timeout: 15000
      }
    );

    return res.status(200).json({
      ok: true,
      message: "Callback requested",
      uniqueId,
      phoneNumber,
      genesys: genesysResponse.data
    });
  } catch (error) {
    const status = error.response?.status || 500;
    const details = error.response?.data || error.message;

    console.error("Genesys callback error:", details);

    return res.status(status).json({
      ok: false,
      error: "Unable to request callback",
      details
    });
  }
});

export default router;
