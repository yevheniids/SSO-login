# Shopify SSO Backend

## Quick Start

1. **Set up dependencies:** `npm install`
2. **Create .env file**
3. **Run the server:**

- Terminal 1: `node index.js`
- Terminal 2: `cloudflared tunnel --url http://localhost:3000`

4. **Open Shopify SSO page:** https://pros-cons-shop-test.myshopify.com/pages/sso?preview_theme_id=138458431601

5. Openthe SSO page settings (https://admin.shopify.com/store/pros-cons-shop-test/themes/138458431601/editor?previewPath=%2Fpages%2Fsso&section=template--17958444367985__sso) and pastethe URL https://tinyurl.com/2cvq5deu

6. Use the first form to get a verification code

7. Use the second form to log in with the code
