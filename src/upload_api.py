import os
import uuid
from datetime import datetime

import boto3
from fastapi import FastAPI, HTTPException, UploadFile, File

from src.utils.logger import get_logger

logger = get_logger(__name__)

STAGING_BUCKET = os.environ["STAGING_BUCKET"]
UPLOAD_PREFIX = os.environ.get("UPLOAD_PREFIX", "incoming/")

app = FastAPI(
    title="CAPSA Upload API",
    description="Minimal HTTP intake endpoint — proxies partner uploads into the CAPSA S3 staging bucket for scanning",
    version="1.0.0",
)

s3 = boto3.client("s3", region_name=os.environ.get("AWS_REGION", "us-east-2"))


@app.get("/health")
async def health_check():
    return {"status": "healthy", "timestamp": datetime.now().isoformat()}


@app.post("/upload")
async def upload_file(file: UploadFile = File(...)):
    if not file.filename:
        raise HTTPException(status_code=400, detail="Missing filename")

    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    key = f"{UPLOAD_PREFIX}{uuid.uuid4()}-{file.filename}"

    try:
        s3.put_object(Bucket=STAGING_BUCKET, Key=key, Body=file_bytes)
    except Exception as e:
        logger.error(f"Failed to upload {file.filename} to staging: {e}")
        raise HTTPException(status_code=502, detail="Failed to store uploaded file")

    logger.info(f"Uploaded {file.filename} ({len(file_bytes)} bytes) to s3://{STAGING_BUCKET}/{key}")

    return {
        "status": "success",
        "bucket": STAGING_BUCKET,
        "key": key,
        "size": len(file_bytes),
    }
