#!/usr/bin/env python3
"""Builds the sign-in emails (the .html files here and subjects.json).

The project also sends the emails of SnapPrint (snapprint.app), so each email
carries the code for everyone and keeps the link for SnapPrint. People who
signed up in the extension (their account has emitra_shop) get the code only:
the link would open snapprint.app.
"""
import json, pathlib

EMITRA = '{{ if .Data.emitra_shop }}'
P = '<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#333333">%s</p>'
CODE = '<p style="margin:0 0 16px;padding:16px;background:#f2f5f9;border-radius:8px;text-align:center;font-family:Consolas,Menlo,monospace;font-size:30px;font-weight:bold;letter-spacing:4px;color:#111111">{{ .Token }}</p>'
SMALL = '<p style="margin:0;font-size:13px;line-height:1.5;color:#666666">%s</p>'

def button(label):
    return ('<p style="margin:0 0 20px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;padding:11px 20px;background:#1f6fd0;border-radius:6px;'
            'color:#ffffff;font-size:15px;font-weight:bold;text-decoration:none">%s</a></p>' % label)

def mail(title, text, link='', foot='If you did not ask for this, ignore this email.', always_link=False):
    ask = P % text
    after = ''
    if link and always_link:
        after = P % 'Otherwise, use this link:' + button(link)
    elif link:  # SnapPrint: its link first, the code only if a page asks for it
        ask = EMITRA + ask + '{{ else }}' + P % 'Press this button to go on:' + button(link) + P % 'Or, if you are asked for a code, type this:' + '{{ end }}'
    return f'''<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:#f5f6f7;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e1e3e6;border-radius:10px"><tr><td style="padding:28px 24px">
<p style="margin:0 0 20px;font-size:13px;font-weight:bold;color:#666666">{EMITRA}e-Mitra Autofill{{{{ else }}}}SnapPrint{{{{ end }}}}</p>
<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#111111">{title}</h1>
{ask}
{CODE}
{P % 'The code works for 1 hour, and only once. Never share it with anyone.'}
{after}
{SMALL % foot}
</td></tr></table>
</body></html>
'''

MAILS = {
    'confirmation': ('{{ .Token }} is your verification code', mail('Verify your email', 'Type this code to finish creating your account:', 'Confirm email address')),
    # always with the link: anyone may be resetting their password on snapprint.app
    'recovery': ('{{ .Token }} is your password reset code', mail('Reset your password', 'If you are asked for a code, type this:', 'Reset password on snapprint.app',
                 'If you did not ask for this, ignore this email. Your password stays the same.', always_link=True)),
    'magic_link': ('{{ .Token }} is your sign-in code', mail('Sign in', 'Type this code to sign in:', 'Sign in')),
    'email_change': ('{{ .Token }} is your code to change your email', mail('Confirm your new email', 'Type this code to change your account email from {{ .Email }} to {{ .NewEmail }}:', 'Confirm new email address',
                     'If you did not ask for this, change your password now.')),
    'invite': ("You've been invited", mail("You've been invited", 'You have been invited to create an account. If you are asked for a code, type this:', 'Accept invitation', 'If you were not expecting this, ignore this email.', always_link=True)),
    'reauthentication': ('{{ .Token }} is your verification code', mail("Confirm it's you", 'Type this code to go on:', foot='If you did not ask for this, change your password now.')),
}

here = pathlib.Path(__file__).parent
if __name__ == '__main__':
    for name, (_, html) in MAILS.items():
        (here / f'{name}.html').write_text(html)
    (here / 'subjects.json').write_text(json.dumps({n: s for n, (s, _) in MAILS.items()}, indent=2) + '\n')
