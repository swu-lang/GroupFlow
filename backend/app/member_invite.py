"""Issue a designated member invitation to bootstrap a legacy project locally."""

import argparse
from uuid import UUID

from app.auth import issue_invitation
from app.db.session import SessionLocal
from app.models import Member


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("member_id", type=UUID)
    parser.add_argument("--base-url", default="http://localhost:8000")
    args = parser.parse_args()
    with SessionLocal() as db:
        member = db.get(Member, args.member_id, with_for_update=True)
        if member is None or member.password_hash:
            parser.error("Choose an existing pending member")
        token = issue_invitation(member)
        db.commit()
        print(f"{args.base_url.rstrip('/')}/?project={member.project_id}#invite={token}")


if __name__ == "__main__":
    main()
