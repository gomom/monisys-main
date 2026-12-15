# Ships warnings and errors of this stack's containers to System Status -> Logs (deploy/logship/logship.py).
# Standard library only. Runs as root only to read Docker's root-owned json-file logs, which are
# mounted read-only; all capabilities are dropped in docker-compose.yml.
FROM python:3.12-slim
COPY deploy/logship/logship.py /app/logship.py
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["python3", "-I", "/app/logship.py"]
