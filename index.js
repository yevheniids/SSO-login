require('dotenv').config();

const accountSid = process.env.ACCOUNT_SID;
const authToken = process.env.AUTH_TOKEN;
const SHOP_DOMAIN = process.env.SHOP_DOMAIN;
const ACCESS_TOKEN = process.env.ACCESS_TOKEN;
const STOREFRONT_ACCESS_TOKEN = process.env.STOREFRONT_ACCESS_TOKEN;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const express = require('express');
const client = require('twilio')(accountSid, authToken);
const {OAuth2Client} = require('google-auth-library');

const app = express();
app.use(express.json());

const cors = require('cors');
const corsOptions = {
  origin: function (origin, callback) {
    if (!origin || origin.includes('.myshopify.com')) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  optionsSuccessStatus: 200
};

app.use(cors(corsOptions));

app.use((req, res, next) => {
  if (req.method === 'OPTIONS') {
    const origin = req.headers.origin;

    if (origin && origin.includes('.myshopify.com')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Max-Age', '86400');
      return res.status(200).end();
    }
  }

  next();
});

app.use(cors(corsOptions));

app.post('/send-verification-code', async (req, res) => {
  try {
    const { phone } = req.body;

    if (!phone) {
      return res.status(400).json({ error: 'Phone number is required' });
    }

    const result = await client.verify.v2
      .services(process.env.SERVICE_SID)
      .verifications
      .create({ to: phone, channel: 'sms' });

    res.json({
      success: true,
      sid: result.sid,
      status: result.status
    });
  } catch (error) {
    console.error('Error sending verification:', error);

    res.status(500).json({
      error: 'Failed to send verification code',
      message: error.message
    });
  }
});

app.post('/check-verification-code', async (req, res) => {
  try {
    const { phone, code } = req.body;

    if (!phone || !code) {
      return res.status(400).json({
        error: 'Phone number and code are required'
      });
    }

    const result = await client.verify.v2
      .services(process.env.SERVICE_SID)
      .verificationChecks
      .create({ to: phone, code });

    if (result.status === 'approved') {
      res.json({
        success: true,
        status: result.status,
        message: 'Verification successful'
      });
    } else {
      res.status(400).json({
        success: false,
        status: result.status,
        message: 'Invalid verification code'
      });
    }
  } catch (error) {
    console.error('Error checking verification:', error);
    res.status(500).json({
      error: 'Failed to verify code',
      message: error.message
    });
  }
});

app.post('/check-customer-exists', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email) {
      return res.status(400).json({
        error: 'Email is required'
      });
    }

    if (!SHOP_DOMAIN || !ACCESS_TOKEN || !STOREFRONT_ACCESS_TOKEN) {
      throw new Error('Missing required environment variables');
    }

    const adminQuery = `
      query getCustomerByEmail($query: String!) {
        customers(first: 1, query: $query) {
          edges {
            node {
              id
              email
              phone
              metafields(first: 1, namespace: "custom") {
                edges {
                  node {
                    key
                    namespace
                    value
                    type
                  }
                }
              }
            }
          }
        }
      }
    `;

    const adminUrl = `https://${SHOP_DOMAIN}/admin/api/2024-01/graphql.json`;
    const adminResponse = await fetch(adminUrl, {
      method: 'POST',
      headers: {
        'X-Shopify-Access-Token': ACCESS_TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        query: adminQuery,
        variables: { query: `email:${email}` }
      })
    });

    const adminResult = await adminResponse.json();

    if (adminResult.errors && adminResult.errors[0]?.extensions?.code !== 'NOT_FOUND') {
      throw new Error(`Admin API error: ${JSON.stringify(adminResult.errors)}`);
    }

    const customers = adminResult.data?.customers?.edges || [];
    const exists = customers.length > 0;

    if (exists) {
      const customer = customers[0].node;
      let ssoData = null;

      if (customer?.metafields?.edges?.length > 0) {
        const metafield = customer.metafields.edges[0].node;
        if (metafield.key === 'sso_data') {
          try {
            ssoData = JSON.parse(metafield.value);
          } catch (e) {
            ssoData = metafield.value;
          }
        }
      }

      res.json({
        exists: true,
        email: email,
        customer: {
          id: customer.id,
          email: customer.email,
          phone: customer.phone,
          ssoData: ssoData
        }
      });
    } else {
      if (!password) {
        return res.status(400).json({
          error: 'Password is required to create customer'
        });
      }

      const ssoDataValue = {
        email: email,
        password: password,
      };

      const storefrontMutation = `
        mutation customerCreate($input: CustomerCreateInput!) {
          customerCreate(input: $input) {
            customer {
              id
              email
              createdAt
            }
            customerUserErrors {
              field
              message
            }
          }
        }
      `;

      const storefrontUrl = `https://${SHOP_DOMAIN}/api/2024-01/graphql.json`;
      const storefrontResponse = await fetch(storefrontUrl, {
        method: 'POST',
        headers: {
          'X-Shopify-Storefront-Access-Token': STOREFRONT_ACCESS_TOKEN,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          query: storefrontMutation,
          variables: {
            input: {
              email: email,
              password: password
            }
          }
        })
      });

      const storefrontResult = await storefrontResponse.json();

      if (storefrontResult.errors) {
        throw new Error(`Storefront API error: ${JSON.stringify(storefrontResult.errors)}`);
      }

      if (storefrontResult.data?.customerCreate?.customerUserErrors?.length > 0) {
        const errors = storefrontResult.data.customerCreate.customerUserErrors;
        throw new Error(`Failed to create customer: ${errors.map(e => e.message).join(', ')}`);
      }

      const newCustomer = storefrontResult.data.customerCreate.customer;

      const metafieldMutation = `
        mutation metafieldsSet($metafields: [MetafieldsSetInput!]!) {
          metafieldsSet(metafields: $metafields) {
            metafields {
              id
              namespace
              key
              value
            }
            userErrors {
              field
              message
            }
          }
        }
      `;

      const adminUrl = `https://${SHOP_DOMAIN}/admin/api/2024-01/graphql.json`;
      const metafieldResponse = await fetch(adminUrl, {
        method: 'POST',
        headers: {
          'X-Shopify-Access-Token': ACCESS_TOKEN,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          query: metafieldMutation,
          variables: {
            metafields: [
              {
                ownerId: newCustomer.id,
                namespace: "custom",
                key: "sso_data",
                type: "single_line_text_field",
                value: JSON.stringify(ssoDataValue)
              }
            ]
          }
        })
      });

      const metafieldResult = await metafieldResponse.json();

      if (metafieldResult.errors) {
        console.error('Error creating metafield:', metafieldResult.errors);
      }

      if (metafieldResult.data?.metafieldsSet?.userErrors?.length > 0) {
        console.error('Metafield user errors:', metafieldResult.data.metafieldsSet.userErrors);
      }

      res.json({
        exists: true,
        email: email,
        customer: {
          id: newCustomer.id,
          email: newCustomer.email,
          createdAt: newCustomer.createdAt,
          ssoData: ssoDataValue
        },
        created: true
      });
    }
  } catch (error) {
    console.error('Error checking customer:', error);

    res.status(500).json({
      error: 'Failed to check customer',
      message: error.message
    });
  }
});

app.post('/auth/google', async (req, res) => {
  try {
    const { idToken, password } = req.body;

    if (!idToken) {
      return res.status(400).json({ error: 'idToken is required' });
    }

    if (!GOOGLE_CLIENT_ID) {
      throw new Error('GOOGLE_CLIENT_ID is not configured');
    }

    if (!SHOP_DOMAIN || !ACCESS_TOKEN || !STOREFRONT_ACCESS_TOKEN) {
      throw new Error('Missing Shopify env vars');
    }

    const oauthClient = new OAuth2Client(GOOGLE_CLIENT_ID);
    const ticket = await oauthClient.verifyIdToken({
      idToken,
      audience: GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();
    const email = payload?.email;
    const givenName = payload?.given_name;
    const familyName = payload?.family_name;

    if (!email) {
      return res.status(400).json({ error: 'Email not present in Google token' });
    }

    const adminQuery = `
      query getCustomerByEmail($query: String!) {
        customers(first: 1, query: $query) {
          edges {
            node {
              id
              email
              phone
              firstName
              lastName
              metafields(first: 1, namespace: "custom") {
                edges {
                  node {
                    key
                    namespace
                    value
                    type
                  }
                }
              }
            }
          }
        }
      }
    `;

    const adminUrl = `https://${SHOP_DOMAIN}/admin/api/2024-01/graphql.json`;
    const adminResponse = await fetch(adminUrl, {
      method: 'POST',
      headers: {
        'X-Shopify-Access-Token': ACCESS_TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        query: adminQuery,
        variables: { query: `email:${email}` }
      })
    });

    const adminResult = await adminResponse.json();
    const customers = adminResult.data?.customers?.edges || [];
    const found = customers.length > 0;

    if (found) {
      const customer = customers[0].node;
      let ssoData = null;

      if (customer?.metafields?.edges?.length > 0) {
        const metafield = customer.metafields.edges[0].node;

        if (metafield.key === 'sso_data') {
          try {
            ssoData = JSON.parse(metafield.value);
          } catch {
            ssoData = metafield.value;
          }
        }
      }

      return res.json({
        success: true,
        exists: true,
        customer: {
          id: customer.id,
          email: customer.email,
          firstName: customer.firstName,
          lastName: customer.lastName,
          ssoData
        }
      });
    }

    if (!password) {
      return res.status(400).json({
        error: 'Password is required to create new customer for Google SSO'
      });
    }

    const ssoDataValue = {
      email,
      password
    };

    const storefrontMutation = `
      mutation customerCreate($input: CustomerCreateInput!) {
        customerCreate(input: $input) {
          customer {
            id
            email
            firstName
            lastName
            createdAt
          }
          customerUserErrors {
            field
            message
          }
        }
      }
    `;

    const storefrontUrl = `https://${SHOP_DOMAIN}/api/2024-01/graphql.json`;
    const storefrontResponse = await fetch(storefrontUrl, {
      method: 'POST',
      headers: {
        'X-Shopify-Storefront-Access-Token': STOREFRONT_ACCESS_TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        query: storefrontMutation,
        variables: {
          input: {
            email,
            password,
            firstName: givenName || undefined,
            lastName: familyName || undefined
          }
        }
      })
    });

    const storefrontResult = await storefrontResponse.json();

    if (storefrontResult.errors) {
      console.error('Storefront API error (customerCreate):', storefrontResult.errors);

      return res.status(500).json({
        error: 'Storefront API error',
        details: storefrontResult.errors
      });
    }

    if (storefrontResult.data?.customerCreate?.customerUserErrors?.length > 0) {
      const errors = storefrontResult.data.customerCreate.customerUserErrors;

      console.error('Customer create errors:', errors);

      return res.status(400).json({
        error: 'Customer create failed',
        details: errors
      });
    }

    const newCustomer = storefrontResult.data.customerCreate.customer;

    const metafieldMutation = `
      mutation metafieldsSet($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) {
          metafields {
            id
            namespace
            key
            value
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    const metafieldResponse = await fetch(adminUrl, {
      method: 'POST',
      headers: {
        'X-Shopify-Access-Token': ACCESS_TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        query: metafieldMutation,
        variables: {
          metafields: [
            {
              ownerId: newCustomer.id,
              namespace: "custom",
              key: "sso_data",
              type: "single_line_text_field",
              value: JSON.stringify(ssoDataValue)
            }
          ]
        }
      })
    });

    const metafieldResult = await metafieldResponse.json();

    if (metafieldResult.errors) {
      console.error('Error creating metafield:', metafieldResult.errors);
    }

    if (metafieldResult.data?.metafieldsSet?.userErrors?.length > 0) {
      console.error('Metafield user errors:', metafieldResult.data.metafieldsSet.userErrors);
    }

    return res.json({
      success: true,
      exists: true,
      created: true,
      customer: {
        id: newCustomer.id,
        email: newCustomer.email,
        firstName: newCustomer.firstName,
        lastName: newCustomer.lastName,
        ssoData: ssoDataValue
      }
    });
  } catch (error) {
    console.error('Google auth error:', error);
    res.status(500).json({
      error: 'Google auth failed',
      message: error.message
    });
  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
