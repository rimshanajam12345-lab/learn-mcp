-- A company always keeps at least one admin. Without one, nobody could invite or remove people.
--
-- The rule is here and not only in the tools, because two admins who remove each other at the
-- same moment would both pass a check made beforehand. D1 runs one write at a time, so the second is refused.
--
-- A person is an admin only when every row they have in the company says so (see IS_ADMIN in
-- src/auth/companies.ts). Deleting a whole company is still possible: by then its row is gone.
CREATE TRIGGER member_keeps_admin_on_delete BEFORE DELETE ON member
WHEN instr(',' || replace(OLD.role, ' ', '') || ',', ',admin,') > 0
	AND EXISTS (SELECT 1 FROM organization WHERE id = OLD.organizationId)
	AND NOT EXISTS (
		SELECT 1 FROM member WHERE organizationId = OLD.organizationId AND userId <> OLD.userId
		GROUP BY userId HAVING MIN(instr(',' || replace(role, ' ', '') || ',', ',admin,') > 0)
	)
BEGIN
	SELECT RAISE(ABORT, 'ONLY_ADMIN');
END;

CREATE TRIGGER member_keeps_admin_on_update BEFORE UPDATE OF role ON member
WHEN instr(',' || replace(OLD.role, ' ', '') || ',', ',admin,') > 0
	AND instr(',' || replace(NEW.role, ' ', '') || ',', ',admin,') = 0
	AND NOT EXISTS (
		SELECT 1 FROM member WHERE organizationId = OLD.organizationId AND userId <> OLD.userId
		GROUP BY userId HAVING MIN(instr(',' || replace(role, ' ', '') || ',', ',admin,') > 0)
	)
BEGIN
	SELECT RAISE(ABORT, 'ONLY_ADMIN');
END;
