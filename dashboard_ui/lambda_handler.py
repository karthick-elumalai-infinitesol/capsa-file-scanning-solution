import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "dashboard_ui"))

from mangum import Mangum

from app import app

handler = Mangum(app)
