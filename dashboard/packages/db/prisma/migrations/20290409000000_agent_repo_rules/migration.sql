-- Rules every pull request of a repository is checked against.
ALTER TABLE "AgentRepo" ADD COLUMN "rules" TEXT;
