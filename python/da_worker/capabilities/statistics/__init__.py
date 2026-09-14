def run_survey(request):
    from .service import run_survey as handler

    return handler(request)

__all__ = ["run_survey"]
