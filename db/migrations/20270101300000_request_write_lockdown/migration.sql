-- Review fix: the web role keeps SELECT only on access_request (ADR-017 item 1). Every change goes through the
-- definer functions, which also do the blocklist, duplicate, token and audit work.
REVOKE INSERT, UPDATE, DELETE ON access_request FROM app_rw;
