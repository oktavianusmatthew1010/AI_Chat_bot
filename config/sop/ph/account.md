# Password reset

intent: password_reset

Use the Forgot Password link on the login page. An OTP is sent to the
registered phone or email. If the OTP doesn't arrive within 2 minutes, the
customer can ask support to resend it after identity verification.

# OTP not received

intent: otp_not_received

OTPs can be delayed by the mobile network. Ask the customer to wait 60
seconds and check their SMS spam folder. If still nothing, confirm their
registered phone number; support can resend the OTP after verifying
identity. Escalate if the registered phone is no longer in the customer's
possession.

# KYC / identity verification

intent: kyc_verification

Identity verification protects the account and is required before the first
withdrawal. The customer uploads, via the Verification tab: a clear photo of
a government ID (driver's license, passport, PhilSys, UMID, or voter's ID), a
selfie holding the same ID, and proof of address dated within the last 3
months. Verification usually completes within the published SLA.

# Account locked

intent: account_locked

Account locks happen for several reasons, including unusual activity, KYC
re-verification, or a security event. Always transfer the customer to the
security team — support never decides why an account is locked.

# Change phone or email

intent: change_contact

Changes to registered contact details require additional verification to
protect the account. Always transfer to a security agent — support never
edits contact details directly.
