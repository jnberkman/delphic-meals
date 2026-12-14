const config = require('../config');
const SITE_URL = () => config.frontendUrl;

/**
 * Port of buildClaimResultPage() from Code.gs:64-85.
 */
function buildClaimResultPage(success, title, message, name) {
  const color = success ? '#336B43' : '#A83838';
  const icon = success ? '&#10003;' : '&#10007;';
  return `<!DOCTYPE html><html lang="en"><head><title>${title} &mdash; Delphic Meals</title>` +
    '<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#F5F3EF">' +
    '<style>*{box-sizing:border-box}body{margin:0;background:#F5F3EF;color:#2C2C2C;font-family:Georgia,serif;display:flex;align-items:center;justify-content:center;min-height:100vh;min-height:100dvh;padding:20px}' +
    '.card{background:#FFFFFF;border:1px solid #D4CFC6;border-radius:6px;padding:36px 26px;max-width:420px;width:100%;text-align:center;box-shadow:0 8px 32px rgba(26,26,26,.08)}' +
    '.rule{width:50px;height:1px;background:linear-gradient(90deg,transparent,#A47E1E,transparent);margin:0 auto 20px}' +
    `.icon{width:54px;height:54px;border-radius:50%;background:${color};color:#fff;font-size:26px;line-height:54px;margin:0 auto 20px}` +
    '.title{font-size:26px;font-weight:600;color:#1A1A1A;margin-bottom:10px}' +
    '.msg{font-size:15px;color:#686258;line-height:1.6;margin-bottom:18px}' +
    '.claimer{font-size:14px;color:#2C2C2C;margin-bottom:24px;padding:8px 12px;background:#F8F7F4;border:1px solid #D4CFC6;border-radius:4px}' +
    '.btn{display:inline-block;background:#8B6914;color:#FFFFFF;text-decoration:none;padding:12px 28px;border-radius:3px;font-family:system-ui,-apple-system,sans-serif;font-size:12px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase}' +
    '.btn:hover{background:#735610}' +
    '.footer{font-family:system-ui,-apple-system,sans-serif;font-size:10px;color:#686258;margin-top:24px;letter-spacing:2px;text-transform:uppercase}</style>' +
    '</head><body><div class="card">' +
    `<div class="icon" aria-hidden="true">${icon}</div>` +
    '<div class="rule"></div>' +
    `<div class="title">${title}</div>` +
    `<div class="msg">${message}</div>` +
    (name ? `<div class="claimer">Claimed by <strong>${name}</strong></div>` : '') +
    `<a href="${SITE_URL()}" class="btn">Open Meal Sign-Ups</a>` +
    '<div class="footer">Delphic Club</div>' +
    '</div></body></html>';
}

function buildEmailShell(kicker, bodyHtml) {
  return '<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F5F3EF;font-family:Georgia,serif;color:#2C2C2C;">' +
    '<div style="max-width:480px;margin:32px auto;background:#FFFFFF;border:1px solid #D4CFC6;border-radius:6px;overflow:hidden;box-shadow:0 2px 12px rgba(26,26,26,.06);">' +
    '<div style="background:#F8F7F4;border-bottom:1px solid #D4CFC6;padding:24px 32px;text-align:center;">' +
    '<div style="font-size:24px;font-weight:600;color:#1A1A1A;letter-spacing:.3px;">Delphic Club</div>' +
    `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:10px;color:#8B6914;margin-top:6px;letter-spacing:2px;text-transform:uppercase;font-weight:600;">${kicker}</div>` +
    '</div>' +
    `<div style="padding:32px;">${bodyHtml}</div>` +
    '</div></body></html>';
}

/**
 * Port of buildSpotUpEmail() from Code.gs:87-105.
 */
function buildSpotUpEmail(origName, dayMeal, time, recipientName, claimUrl) {
  const greeting = recipientName ? `Hi ${recipientName},` : 'Hi,';
  return buildEmailShell('Spot Up Alert',
    `<p style="margin:0 0 8px;font-size:14px;color:#686258;">${greeting}</p>` +
    '<p style="margin:0 0 28px;font-size:16px;color:#1A1A1A;line-height:1.6;">' +
    `<strong>${origName}</strong> spotted up their <strong>${dayMeal}</strong> spot` +
    (time ? ` (<strong>${time}</strong>)` : '') + '.</p>' +
    '<div style="text-align:center;margin:0 0 26px;">' +
    `<a href="${claimUrl}" style="display:inline-block;background:#8B6914;color:#FFFFFF;text-decoration:none;padding:14px 36px;border-radius:3px;font-family:system-ui,-apple-system,sans-serif;font-size:13px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase;">Claim This Spot</a>` +
    '</div>' +
    '<p style="margin:0;font-size:12px;color:#686258;text-align:center;line-height:1.6;font-style:italic;">First click claims it &mdash; link is single-use. If already taken you\'ll see a message.</p>'
  );
}

/**
 * Port of buildAccessRequestEmail() from Code.gs:779-796.
 */
function buildAccessRequestEmail(requesterName, requesterEmail, adminName, siteUrl) {
  const greeting = adminName ? `Hi ${adminName},` : 'Hi,';
  return buildEmailShell('Access Request',
    `<p style="margin:0 0 8px;font-size:14px;color:#686258;">${greeting}</p>` +
    '<p style="margin:0 0 18px;font-size:16px;color:#1A1A1A;line-height:1.6;">' +
    `<strong>${requesterName}</strong> (<a href="mailto:${requesterEmail}" style="color:#8B6914;">${requesterEmail}</a>) has requested access to Delphic Meals.</p>` +
    '<p style="margin:0 0 28px;font-size:14px;color:#686258;line-height:1.6;">Sign in to the site and open the <strong>Admin</strong> tab to approve or deny this request.</p>' +
    '<div style="text-align:center;margin:0 0 8px;">' +
    `<a href="${siteUrl}" style="display:inline-block;background:#8B6914;color:#FFFFFF;text-decoration:none;padding:14px 36px;border-radius:3px;font-family:system-ui,-apple-system,sans-serif;font-size:13px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase;">Open Admin Tab</a>` +
    '</div>'
  );
}

/**
 * Port of buildApprovalEmail() from Code.gs:798-813.
 */
function buildApprovalEmail(recipientName, siteUrl) {
  const greeting = recipientName ? `Hi ${recipientName},` : 'Hi,';
  return buildEmailShell('Access Approved',
    `<p style="margin:0 0 8px;font-size:14px;color:#686258;">${greeting}</p>` +
    '<p style="margin:0 0 28px;font-size:16px;color:#1A1A1A;line-height:1.6;">Your access to <strong>Delphic Meals</strong> has been approved. You can now sign in with your Google account.</p>' +
    '<div style="text-align:center;margin:0 0 8px;">' +
    `<a href="${siteUrl}" style="display:inline-block;background:#8B6914;color:#FFFFFF;text-decoration:none;padding:14px 36px;border-radius:3px;font-family:system-ui,-apple-system,sans-serif;font-size:13px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase;">Sign In Now</a>` +
    '</div>'
  );
}

module.exports = { buildClaimResultPage, buildSpotUpEmail, buildAccessRequestEmail, buildApprovalEmail };
