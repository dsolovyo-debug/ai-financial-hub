#!/usr/bin/env python3
"""Upload the 512x512 Play Store icon via the Google Play Developer API."""
import argparse
import json
import os
import sys
from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload

SCOPES = ["https://www.googleapis.com/auth/androidpublisher"]


def main() -> int:
    parser = argparse.ArgumentParser(description="Publish app icon to Google Play Console")
    parser.add_argument("--package", required=True, help="Android applicationId / package name")
    parser.add_argument("--icon", required=True, help="Path to 512x512 PNG icon")
    parser.add_argument("--language", default="en-US", help="BCP-47 store listing language")
    args = parser.parse_args()

    raw_sa = os.environ.get("PLAY_SA_JSON", "").strip()
    if not raw_sa:
        print("::warning::PLAY_SA_JSON is empty; skipping Play Console icon upload.")
        return 0

    if not os.path.isfile(args.icon):
        print(f"::error::Icon file not found: {args.icon}", file=sys.stderr)
        return 1

    sa_info = json.loads(raw_sa)
    creds = service_account.Credentials.from_service_account_info(sa_info, scopes=SCOPES)
    service = build("androidpublisher", "v3", credentials=creds, cache_discovery=False)

    try:
        edit = service.edits().insert(packageName=args.package, body={}).execute()
        edit_id = edit["id"]

        try:
            service.edits().images().deleteall(
                packageName=args.package,
                editId=edit_id,
                language=args.language,
                imageType="icon",
            ).execute()
        except HttpError as exc:
            if exc.resp.status not in (400, 404):
                raise

        media = MediaFileUpload(args.icon, mimetype="image/png", resumable=False)
        uploaded = service.edits().images().upload(
            packageName=args.package,
            editId=edit_id,
            language=args.language,
            imageType="icon",
            media_body=media,
        ).execute()

        try:
            committed = service.edits().commit(packageName=args.package, editId=edit_id).execute()
        except HttpError as exc:
            if "changesNotSentForReview" in str(exc):
                committed = service.edits().commit(
                    packageName=args.package,
                    editId=edit_id,
                    changesNotSentForReview=True,
                ).execute()
            else:
                raise

        img_info = uploaded.get("image", {})
        print(
            f"Uploaded Play icon for {args.package} ({args.language}): "
            f"id={img_info.get('id')} sha1={img_info.get('sha1')} edit={committed.get('id')}"
        )
        return 0
    except HttpError as exc:
        print(f"::error::Google Play API error for {args.package}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())